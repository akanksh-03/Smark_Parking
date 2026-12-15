-- Migration 002: Non-destructive upgrade for booking lifecycle, operator permissions,
-- notifications, and audit activity logs.
-- Designed to preserve all existing users, parking lots, slots, and bookings.
-- Execute via MySQL CLI / Workbench OR run `node database/migrate.js`.

USE smart_parking_db;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(50) PRIMARY KEY,
    description VARCHAR(255) NOT NULL,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notifications (
    notification_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(120) NOT NULL,
    message VARCHAR(500) NOT NULL,
    type ENUM('booking_confirmed', 'booking_cancelled', 'booking_completed', 'booking_no_show', 'system') NOT NULL DEFAULT 'system',
    related_booking_id BIGINT UNSIGNED NULL,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_notification_user FOREIGN KEY (user_id)
        REFERENCES users(user_id) ON DELETE CASCADE,
    CONSTRAINT fk_notification_booking FOREIGN KEY (related_booking_id)
        REFERENCES bookings(booking_id) ON DELETE SET NULL,
    INDEX idx_notifications_user_read (user_id, is_read, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS activity_logs (
    log_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    actor_id BIGINT UNSIGNED NULL,
    actor_role ENUM('driver', 'operator', 'admin', 'system') NOT NULL DEFAULT 'system',
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id BIGINT UNSIGNED NULL,
    details TEXT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_activity_actor FOREIGN KEY (actor_id)
        REFERENCES users(user_id) ON DELETE SET NULL,
    INDEX idx_activity_created (created_at),
    INDEX idx_activity_entity (entity_type, entity_id),
    INDEX idx_activity_actor (actor_id, created_at)
) ENGINE=InnoDB;

DELIMITER $$

DROP PROCEDURE IF EXISTS sp_smart_parking_migrate_002$$
CREATE PROCEDURE sp_smart_parking_migrate_002()
BEGIN
    -- users.updated_at
    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'updated_at'
    ) THEN
        ALTER TABLE users ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;
    END IF;

    -- parking_lots.operator_can_manage_slots & updated_at
    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'parking_lots' AND COLUMN_NAME = 'operator_can_manage_slots'
    ) THEN
        ALTER TABLE parking_lots ADD COLUMN operator_can_manage_slots BOOLEAN NOT NULL DEFAULT TRUE AFTER operator_id;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'parking_lots' AND COLUMN_NAME = 'updated_at'
    ) THEN
        ALTER TABLE parking_lots ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'parking_lots' AND INDEX_NAME = 'idx_lots_operator_active'
    ) THEN
        ALTER TABLE parking_lots ADD INDEX idx_lots_operator_active (operator_id, is_active);
    END IF;

    -- parking_slots.created_at
    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'parking_slots' AND COLUMN_NAME = 'created_at'
    ) THEN
        ALTER TABLE parking_slots ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;
    END IF;

    -- bookings lifecycle & audit columns
    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'checked_in_at'
    ) THEN
        ALTER TABLE bookings ADD COLUMN checked_in_at DATETIME NULL AFTER status;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'completed_at'
    ) THEN
        ALTER TABLE bookings ADD COLUMN completed_at DATETIME NULL AFTER checked_in_at;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'cancelled_at'
    ) THEN
        ALTER TABLE bookings ADD COLUMN cancelled_at DATETIME NULL AFTER completed_at;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'cancelled_by'
    ) THEN
        ALTER TABLE bookings ADD COLUMN cancelled_by BIGINT UNSIGNED NULL AFTER cancelled_at;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'status_updated_by'
    ) THEN
        ALTER TABLE bookings ADD COLUMN status_updated_by BIGINT UNSIGNED NULL AFTER cancelled_by;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'status_note'
    ) THEN
        ALTER TABLE bookings ADD COLUMN status_note VARCHAR(255) NULL AFTER status_updated_by;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'updated_at'
    ) THEN
        ALTER TABLE bookings ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;
    END IF;

    -- bookings foreign keys
    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND CONSTRAINT_NAME = 'fk_booking_cancelled_by'
    ) THEN
        ALTER TABLE bookings
            ADD CONSTRAINT fk_booking_cancelled_by FOREIGN KEY (cancelled_by) REFERENCES users(user_id) ON DELETE SET NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND CONSTRAINT_NAME = 'fk_booking_status_updated_by'
    ) THEN
        ALTER TABLE bookings
            ADD CONSTRAINT fk_booking_status_updated_by FOREIGN KEY (status_updated_by) REFERENCES users(user_id) ON DELETE SET NULL;
    END IF;

    -- bookings reporting/search indexes
    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_created_at'
    ) THEN
        ALTER TABLE bookings ADD INDEX idx_bookings_created_at (created_at);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND INDEX_NAME = 'idx_bookings_vehicle'
    ) THEN
        ALTER TABLE bookings ADD INDEX idx_bookings_vehicle (vehicle_number);
    END IF;
END$$

DELIMITER ;

CALL sp_smart_parking_migrate_002();
DROP PROCEDURE IF EXISTS sp_smart_parking_migrate_002;

INSERT IGNORE INTO schema_migrations (version, description) VALUES
    ('001', 'Initial Smart Parking schema'),
    ('002', 'Booking lifecycle, operator permissions, notifications, and activity logs');
