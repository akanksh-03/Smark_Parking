const fs = require("node:fs");
const path = require("node:path");
const { listMigrationFiles } = require("./migrate");

function splitTopLevelCommas(body) {
    const items = [];
    let current = "";
    let depth = 0;
    let inSingleQuote = false;

    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        const prev = i > 0 ? body[i - 1] : "";

        if (ch === "'" && prev !== "\\") {
            inSingleQuote = !inSingleQuote;
            current += ch;
            continue;
        }

        if (!inSingleQuote) {
            if (ch === "(") depth++;
            else if (ch === ")") depth = Math.max(0, depth - 1);
            else if (ch === "," && depth === 0) {
                if (current.trim()) items.push(current.trim());
                current = "";
                continue;
            }
        }
        current += ch;
    }

    if (current.trim()) items.push(current.trim());
    return items;
}

function stripSqlComments(sqlText) {
    return sqlText
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n");
}

function normalizeSqlOutsideQuotes(text) {
    let result = "";
    let current = "";
    let inSingleQuote = false;

    const flushUnquoted = () => {
        if (!current) return;
        result += current
            .replace(/\s+/g, " ")
            .replace(/\s*\(\s*/g, "(")
            .replace(/\s*\)\s*/g, ")")
            .replace(/\s*,\s*/g, ",")
            .toUpperCase();
        current = "";
    };

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const prev = i > 0 ? text[i - 1] : "";
        if (ch === "'" && prev !== "\\") {
            if (!inSingleQuote) {
                flushUnquoted();
                inSingleQuote = true;
                current = ch;
            } else if (text[i + 1] === "'") {
                // SQL-escaped '' inside literal
                current += "''";
                i++;
            } else {
                current += ch;
                result += current;
                current = "";
                inSingleQuote = false;
            }
        } else {
            current += ch;
        }
    }

    if (inSingleQuote) {
        result += current;
    } else {
        flushUnquoted();
    }

    return result.trim();
}

function normalizeSqlFragment(text) {
    let result = "";
    let current = "";
    let inSingleQuote = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const prev = i > 0 ? text[i - 1] : "";
        if (ch === "'" && prev !== "\\") {
            if (!inSingleQuote) {
                result += current.replace(/\s+/g, " ").replace(/\s*,\s*/g, ",");
                current = ch;
                inSingleQuote = true;
            } else if (text[i + 1] === "'") {
                current += "''";
                i++;
            } else {
                result += current + ch;
                current = "";
                inSingleQuote = false;
            }
        } else {
            current += ch;
        }
    }

    if (inSingleQuote) {
        result += current;
    } else {
        result += current.replace(/\s+/g, " ").replace(/\s*,\s*/g, ",");
    }

    return result.trim();
}

function parseColumnDefinition(rawDef) {
    // Strip optional trailing AFTER <col> or FIRST from ALTER TABLE ADD COLUMN
    const def = normalizeSqlFragment(rawDef)
        .replace(/\s+AFTER\s+[a-zA-Z0-9_]+$/i, "")
        .replace(/\s+FIRST$/i, "")
        .trim();

    // Extract leading data type without a broken \b after closing ')'
    const typeMatch = /^(ENUM\s*\([^)]+\)|DECIMAL\s*\(\s*\d+\s*,\s*\d+\s*\)|DECIMAL\s*\(\s*\d+\s*\)|VARCHAR\s*\(\s*\d+\s*\)|CHAR\s*\(\s*\d+\s*\)|TINYINT\s*\(\s*\d+\s*\)(?:\s+UNSIGNED)?|BIGINT(?:\s+UNSIGNED)?|INT(?:\s+UNSIGNED)?|BOOLEAN|TEXT|DATETIME|TIMESTAMP)(?=$|\s)([\s\S]*)$/i.exec(def);
    if (!typeMatch) {
        const fallbackType = normalizeSqlOutsideQuotes(def);
        return {
            raw: fallbackType,
            type: fallbackType,
            nullable: null,
            defaultValue: null,
            primaryKey: false,
            unique: false,
            autoIncrement: false
        };
    }

    let type = normalizeSqlOutsideQuotes(typeMatch[1]);
    if (type === "TINYINT(1)") type = "BOOLEAN";
    const rest = typeMatch[2].trim();

    const primaryKey = /\bPRIMARY\s+KEY\b/i.test(rest);
    const unique = /\bUNIQUE(?:\s+KEY)?\b/i.test(rest);
    const autoIncrement = /\bAUTO_INCREMENT\b/i.test(rest);

    let nullable = true;
    if (primaryKey || /\bNOT\s+NULL\b/i.test(rest)) {
        nullable = false;
    } else if (/\bNULL\b/i.test(rest)) {
        nullable = true;
    }

    let defaultValue = null;
    const defaultMatch = /\bDEFAULT\s+(CURRENT_TIMESTAMP(?:\s*\(\s*\))?(?:\s+ON\s+UPDATE\s+CURRENT_TIMESTAMP(?:\s*\(\s*\))?)?|TRUE|FALSE|NULL|'(?:\\.|''|[^'])*'|-?\d+(?:\.\d+)?)/i.exec(rest);
    if (defaultMatch) {
        if (defaultMatch[1].startsWith("'")) {
            defaultValue = defaultMatch[1]; // Preserve exact string literal case
        } else {
            defaultValue = defaultMatch[1]
                .replace(/\(\s*\)/g, "")
                .replace(/\s+/g, " ")
                .toUpperCase();
        }
    }

    return {
        type,
        nullable,
        defaultValue,
        primaryKey,
        unique,
        autoIncrement
    };
}

function extractTablesFromCreateStatements(rawSql) {
    const sqlText = stripSqlComments(rawSql);
    const tables = new Map();
    const tableRegex = /CREATE TABLE IF NOT EXISTS\s+([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\)\s*ENGINE=/gi;

    let match;
    while ((match = tableRegex.exec(sqlText)) !== null) {
        const tableName = match[1];
        const body = match[2];
        const cols = new Map();
        const indexes = new Map();
        const foreignKeys = new Map();
        const checks = new Map();

        for (const entry of splitTopLevelCommas(body)) {
            const clause = normalizeSqlFragment(entry);
            if (!clause) continue;

            // Index / Unique Key
            const idxMatch = /^(UNIQUE\s+KEY|INDEX|KEY)\s+([a-zA-Z0-9_]+)\s*\(([^)]+)\)$/i.exec(clause);
            if (idxMatch) {
                indexes.set(idxMatch[2], {
                    unique: /^UNIQUE/i.test(idxMatch[1]),
                    columns: idxMatch[3].split(",").map((c) => c.trim())
                });
                continue;
            }

            // Foreign Key Constraint
            const fkMatch = /^CONSTRAINT\s+([a-zA-Z0-9_]+)\s+FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+([a-zA-Z0-9_]+)\s*\(([^)]+)\)(?:\s+ON\s+DELETE\s+(SET\s+NULL|CASCADE|RESTRICT|NO\s+ACTION))?/i.exec(clause);
            if (fkMatch) {
                foreignKeys.set(fkMatch[1], {
                    columns: fkMatch[2].split(",").map((c) => c.trim()),
                    refTable: fkMatch[3],
                    refColumns: fkMatch[4].split(",").map((c) => c.trim()),
                    onDelete: fkMatch[5] ? fkMatch[5].replace(/\s+/g, " ").toUpperCase() : "RESTRICT"
                });
                continue;
            }

            // CHECK Constraint
            const chkMatch = /^CONSTRAINT\s+([a-zA-Z0-9_]+)\s+CHECK\s*\(([\s\S]+)\)$/i.exec(clause);
            if (chkMatch) {
                checks.set(chkMatch[1], {
                    expression: chkMatch[2].replace(/\s+/g, " ").trim().toUpperCase()
                });
                continue;
            }

            if (/^(?:PRIMARY|FOREIGN|UNIQUE|CHECK|KEY|INDEX)\b/i.test(clause)) {
                continue;
            }

            // Column Definition
            const colMatch = /^([a-zA-Z0-9_]+)\s+([\s\S]+)$/.exec(clause);
            if (colMatch) {
                cols.set(colMatch[1], parseColumnDefinition(colMatch[2]));
            }
        }

        tables.set(tableName, { cols, indexes, foreignKeys, checks });
    }

    return tables;
}

function applyAlterStatementsToModel(tables, rawSql) {
    const sqlText = stripSqlComments(rawSql);
    const alterRegex = /ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+([\s\S]*?);/gi;
    let m;

    while ((m = alterRegex.exec(sqlText)) !== null) {
        const tableName = m[1];
        const actionSql = normalizeSqlFragment(m[2]);
        const table = tables.get(tableName);
        if (!table) {
            throw new Error(`Migration alters unknown table '${tableName}'.`);
        }

        let match;
        if ((match = /^ADD\s+COLUMN\s+([a-zA-Z0-9_]+)\s+([\s\S]+)$/i.exec(actionSql))) {
            table.cols.set(match[1], parseColumnDefinition(match[2]));
        } else if ((match = /^MODIFY\s+COLUMN\s+([a-zA-Z0-9_]+)\s+([\s\S]+)$/i.exec(actionSql))) {
            table.cols.set(match[1], parseColumnDefinition(match[2]));
        } else if ((match = /^CHANGE\s+COLUMN\s+([a-zA-Z0-9_]+)\s+([a-zA-Z0-9_]+)\s+([\s\S]+)$/i.exec(actionSql))) {
            table.cols.delete(match[1]);
            table.cols.set(match[2], parseColumnDefinition(match[3]));
        } else if ((match = /^DROP\s+(?:INDEX|KEY)\s+([a-zA-Z0-9_]+)$/i.exec(actionSql))) {
            table.indexes.delete(match[1]);
        } else if ((match = /^DROP\s+FOREIGN\s+KEY\s+([a-zA-Z0-9_]+)$/i.exec(actionSql))) {
            table.foreignKeys.delete(match[1]);
        } else if ((match = /^ADD\s+(UNIQUE\s+)?(?:INDEX|KEY)\s+([a-zA-Z0-9_]+)\s*\(([^)]+)\)$/i.exec(actionSql))) {
            table.indexes.set(match[2], {
                unique: Boolean(match[1]),
                columns: match[3].split(",").map((c) => c.trim())
            });
        } else if ((match = /^ADD\s+CONSTRAINT\s+([a-zA-Z0-9_]+)\s+FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+([a-zA-Z0-9_]+)\s*\(([^)]+)\)(?:\s+ON\s+DELETE\s+(SET\s+NULL|CASCADE|RESTRICT|NO\s+ACTION))?$/i.exec(actionSql))) {
            table.foreignKeys.set(match[1], {
                columns: match[2].split(",").map((c) => c.trim()),
                refTable: match[3],
                refColumns: match[4].split(",").map((c) => c.trim()),
                onDelete: match[5] ? match[5].replace(/\s+/g, " ").toUpperCase() : "RESTRICT"
            });
        } else if ((match = /^ADD\s+CONSTRAINT\s+([a-zA-Z0-9_]+)\s+CHECK\s*\(([\s\S]+)\)$/i.exec(actionSql))) {
            table.checks.set(match[1], {
                expression: match[2].replace(/\s+/g, " ").trim().toUpperCase()
            });
        }
    }
}

function compareTableModels(expectedTables, snapshotTables) {
    const errors = [];

    for (const [tableName, expected] of expectedTables.entries()) {
        const actual = snapshotTables.get(tableName);
        if (!actual) {
            errors.push(`schema.sql is missing table '${tableName}' defined in migrations.`);
            continue;
        }

        // Columns (type, nullability, default, key attributes)
        for (const [colName, expCol] of expected.cols.entries()) {
            const actCol = actual.cols.get(colName);
            if (!actCol) {
                errors.push(`schema.sql table '${tableName}' is missing column '${colName}'.`);
                continue;
            }
            if (expCol.type !== actCol.type) {
                errors.push(`Column '${tableName}.${colName}' type mismatch: migrations=${expCol.type}, schema.sql=${actCol.type}.`);
            }
            if (expCol.nullable !== actCol.nullable) {
                errors.push(`Column '${tableName}.${colName}' nullability mismatch: migrations=${expCol.nullable ? "NULL" : "NOT NULL"}, schema.sql=${actCol.nullable ? "NULL" : "NOT NULL"}.`);
            }
            if (expCol.defaultValue !== actCol.defaultValue) {
                errors.push(`Column '${tableName}.${colName}' default mismatch: migrations=${expCol.defaultValue ?? "NONE"}, schema.sql=${actCol.defaultValue ?? "NONE"}.`);
            }
            if (expCol.primaryKey !== actCol.primaryKey || expCol.unique !== actCol.unique || expCol.autoIncrement !== actCol.autoIncrement) {
                errors.push(`Column '${tableName}.${colName}' key/auto_increment attribute mismatch.`);
            }
        }
        for (const colName of actual.cols.keys()) {
            if (!expected.cols.has(colName)) {
                errors.push(`schema.sql table '${tableName}' has extra column '${colName}' not defined in migrations.`);
            }
        }

        // Indexes (uniqueness & column list)
        for (const [idxName, expIdx] of expected.indexes.entries()) {
            const actIdx = actual.indexes.get(idxName);
            if (!actIdx) {
                errors.push(`schema.sql table '${tableName}' is missing index '${idxName}'.`);
                continue;
            }
            if (expIdx.unique !== actIdx.unique || expIdx.columns.join(",") !== actIdx.columns.join(",")) {
                errors.push(
                    `Index '${tableName}.${idxName}' definition mismatch: migrations=${expIdx.unique ? "UNIQUE " : ""}(${expIdx.columns.join(",")}), schema.sql=${actIdx.unique ? "UNIQUE " : ""}(${actIdx.columns.join(",")}).`
                );
            }
        }
        for (const idxName of actual.indexes.keys()) {
            if (!expected.indexes.has(idxName)) {
                errors.push(`schema.sql table '${tableName}' has extra index '${idxName}' not defined in migrations.`);
            }
        }

        // Foreign Keys (columns, referenced table/columns, ON DELETE action)
        for (const [fkName, expFk] of expected.foreignKeys.entries()) {
            const actFk = actual.foreignKeys.get(fkName);
            if (!actFk) {
                errors.push(`schema.sql table '${tableName}' is missing foreign key '${fkName}'.`);
                continue;
            }
            const expSig = `${expFk.columns.join(",")}->${expFk.refTable}(${expFk.refColumns.join(",")}) ON DELETE ${expFk.onDelete}`;
            const actSig = `${actFk.columns.join(",")}->${actFk.refTable}(${actFk.refColumns.join(",")}) ON DELETE ${actFk.onDelete}`;
            if (expSig !== actSig) {
                errors.push(`Foreign key '${tableName}.${fkName}' mismatch: migrations=[${expSig}], schema.sql=[${actSig}].`);
            }
        }
        for (const fkName of actual.foreignKeys.keys()) {
            if (!expected.foreignKeys.has(fkName)) {
                errors.push(`schema.sql table '${tableName}' has extra foreign key '${fkName}' not defined in migrations.`);
            }
        }

        // CHECK constraints
        for (const [chkName, expChk] of expected.checks.entries()) {
            const actChk = actual.checks.get(chkName);
            if (!actChk) {
                errors.push(`schema.sql table '${tableName}' is missing CHECK constraint '${chkName}'.`);
                continue;
            }
            if (expChk.expression !== actChk.expression) {
                errors.push(`CHECK constraint '${tableName}.${chkName}' mismatch: migrations=(${expChk.expression}), schema.sql=(${actChk.expression}).`);
            }
        }
        for (const chkName of actual.checks.keys()) {
            if (!expected.checks.has(chkName)) {
                errors.push(`schema.sql table '${tableName}' has extra CHECK constraint '${chkName}' not defined in migrations.`);
            }
        }
    }

    for (const tableName of snapshotTables.keys()) {
        if (!expectedTables.has(tableName)) {
            errors.push(`schema.sql defines extra table '${tableName}' not present in migrations.`);
        }
    }

    return errors;
}

function verifySchemaSync({
    migrationsDir = path.join(__dirname, "migrations"),
    schemaPath = path.join(__dirname, "schema.sql")
} = {}) {
    const migrations = listMigrationFiles(migrationsDir);
    const expectedTables = new Map();
    const expectedVersions = [];

    for (const migration of migrations) {
        expectedVersions.push(migration.version);
        const sqlText = fs.readFileSync(migration.fullPath, "utf8");
        const created = extractTablesFromCreateStatements(sqlText);
        for (const [name, def] of created.entries()) {
            expectedTables.set(name, def);
        }
        applyAlterStatementsToModel(expectedTables, sqlText);
    }

    const schemaSql = fs.readFileSync(schemaPath, "utf8");
    const snapshotTables = extractTablesFromCreateStatements(schemaSql);
    const errors = compareTableModels(expectedTables, snapshotTables);

    for (const version of expectedVersions) {
        if (!new RegExp(`'${version}'`).test(schemaSql)) {
            errors.push(`schema.sql does not record migration version '${version}' in schema_migrations.`);
        }
    }

    if (errors.length > 0) {
        throw new Error(`Schema snapshot drift detected:\n- ${errors.join("\n- ")}`);
    }

    return {
        tablesCount: expectedTables.size,
        migrationsCount: expectedVersions.length,
        versions: expectedVersions
    };
}

if (require.main === module) {
    try {
        const result = verifySchemaSync();
        console.log(
            `Schema sync verified: database/schema.sql matches migrations (${result.versions.join(", ")}) across ${result.tablesCount} tables.`
        );
    } catch (err) {
        console.error(err.message);
        process.exitCode = 1;
    }
}

module.exports = {
    splitTopLevelCommas,
    parseColumnDefinition,
    extractTablesFromCreateStatements,
    applyAlterStatementsToModel,
    compareTableModels,
    verifySchemaSync
};
