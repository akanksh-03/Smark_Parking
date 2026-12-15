-- Migration 004: Rename Driver role and driver_id identifiers to Customer / customer_id
-- Non-destructive migration for MySQL 8.0.16+.
-- Preserves all existing users, parking lots, parking slots, bookings, notifications, and activity logs.

USE smart_parking_db;

DELIMITER $$

DROP PROCEDURE IF EXISTS sp_smart_parking_migrate_004$$
CREATE PROCEDURE sp_smart_parking_migrate_004()
BEGIN
    DECLARE v_has_driver_enum INT DEFAULT 0;
    DECLARE v_has_actor_driver_enum INT DEFAULT 0;

    -- 1. Convert users.role ENUM('driver', 'operator', 'admin') -> ENUM('customer', 'operator', 'admin') without data loss
    SELECT COUNT(*) INTO v_has_driver_enum
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'users'
      AND COLUMN_NAME = 'role'
      AND COLUMN_TYPE LIKE '%driver%';

    IF v_has_driver_enum > 0 THEN
        ALTER TABLE users MODIFY COLUMN role ENUM('driver', 'customer', 'operator', 'admin') NOT NULL DEFAULT 'customer';
        UPDATE users SET role = 'customer' WHERE role = 'driver';
        ALTER TABLE users MODIFY COLUMN role ENUM('customer', 'operator', 'admin') NOT NULL DEFAULT 'customer';
    END IF;

    -- 2. Convert activity_logs.actor_role ENUM('driver', ...) -> ENUM('customer', ...) without data loss
    SELECT COUNT(*) INTO v_has_actor_driver_enum
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'activity_logs'
      AND COLUMN_NAME = 'actor_role'
      AND COLUMN_TYPE LIKE '%driver%';

    IF v_has_actor_driver_enum > 0 THEN
        ALTER TABLE activity_logs MODIFY COLUMN actor_role ENUM('driver', 'customer', 'operator', 'admin', 'system') NOT NULL DEFAULT 'system';
        UPDATE activity_logs SET actor_role = 'customer' WHERE actor_role = 'driver';
        ALTER TABLE activity_logs MODIFY COLUMN actor_role ENUM('customer', 'operator', 'admin', 'system') NOT NULL DEFAULT 'system';
    END IF;

    -- 3. Rename bookings.driver_id -> bookings.customer_id along with FK and index
    IF EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND CONSTRAINT_NAME = 'fk_booking_driver'
    ) THEN
        ALTER TABLE bookings DROP FOREIGN KEY fk_booking_driver;
    END IF;

    IF EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_driver_bookings'
    ) THEN
        ALTER TABLE bookings DROP INDEX idx_driver_bookings;
    END IF;

    IF EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'driver_id'
    ) AND NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'customer_id'
    ) THEN
        ALTER TABLE bookings CHANGE COLUMN driver_id customer_id BIGINT UNSIGNED NOT NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_customer_bookings'
    ) THEN
        ALTER TABLE bookings ADD INDEX idx_customer_bookings (customer_id, created_at);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND CONSTRAINT_NAME = 'fk_booking_customer'
    ) THEN
        ALTER TABLE bookings ADD CONSTRAINT fk_booking_customer FOREIGN KEY (customer_id) REFERENCES users(user_id);
    END IF;
END$$

DELIMITER ;

CALL sp_smart_parking_migrate_004();
DROP PROCEDURE IF EXISTS sp_smart_parking_migrate_004;

INSERT IGNORE INTO schema_migrations (version, description) VALUES
    ('004', 'Rename driver role and driver_id identifiers to customer and customer_id');
