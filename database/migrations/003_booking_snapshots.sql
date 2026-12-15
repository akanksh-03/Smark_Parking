-- Migration 003: Historical Booking Snapshot Fields
-- Non-destructive migration for MySQL 8.0.16+.
-- Preserves all existing bookings; leaves unknowable historical fields NULL.

USE smart_parking_db;

DELIMITER $$

DROP PROCEDURE IF EXISTS sp_smart_parking_migrate_003$$
CREATE PROCEDURE sp_smart_parking_migrate_003()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'hourly_rate_at_booking'
    ) THEN
        ALTER TABLE bookings ADD COLUMN hourly_rate_at_booking DECIMAL(10,2) NULL AFTER total_amount;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'charged_hours'
    ) THEN
        ALTER TABLE bookings ADD COLUMN charged_hours INT UNSIGNED NULL AFTER hourly_rate_at_booking;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'booked_slot_type'
    ) THEN
        ALTER TABLE bookings ADD COLUMN booked_slot_type ENUM('car', 'bike', 'ev') NULL AFTER charged_hours;
    END IF;
END$$

DELIMITER ;

CALL sp_smart_parking_migrate_003();
DROP PROCEDURE IF EXISTS sp_smart_parking_migrate_003;

INSERT IGNORE INTO schema_migrations (version, description) VALUES
    ('003', 'Booking snapshot fields (hourly_rate_at_booking, charged_hours, booked_slot_type)');
