-- Smart Parking Management System - Fresh-Install Schema Snapshot (v2.0)
-- SOURCE OF TRUTH: Numbered migrations in database/migrations/ (001 -> 002 -> 003 -> 004).
-- Do not modify schema.sql independently without updating database/migrations/ and running `npm.cmd run schema:verify`.
-- For upgrading an existing database without data loss, execute: npm.cmd run migrate

CREATE DATABASE IF NOT EXISTS smart_parking_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE smart_parking_db;

-- After registering your administrator account (or running database/seed.js),
-- you can promote an account explicitly via SQL if needed:
-- UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';

CREATE TABLE IF NOT EXISTS users (
    user_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    phone VARCHAR(20),
    role ENUM('customer', 'operator', 'admin') NOT NULL DEFAULT 'customer',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_users_role_active (role, is_active)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS parking_lots (
    lot_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    address VARCHAR(255) NOT NULL,
    city VARCHAR(100) NOT NULL,
    description TEXT,
    hourly_rate DECIMAL(10,2) NOT NULL,
    operator_id BIGINT UNSIGNED NULL,
    operator_can_manage_slots BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT chk_parking_lot_rate CHECK (hourly_rate > 0),
    CONSTRAINT fk_lot_operator FOREIGN KEY (operator_id)
        REFERENCES users(user_id) ON DELETE SET NULL,
    INDEX idx_lots_city_active (city, is_active),
    INDEX idx_lots_operator_active (operator_id, is_active)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS parking_slots (
    slot_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    lot_id BIGINT UNSIGNED NOT NULL,
    slot_number VARCHAR(20) NOT NULL,
    slot_type ENUM('car', 'bike', 'ev') NOT NULL DEFAULT 'car',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_lot_slot_number (lot_id, slot_number),
    CONSTRAINT fk_slot_lot FOREIGN KEY (lot_id)
        REFERENCES parking_lots(lot_id) ON DELETE CASCADE,
    INDEX idx_slots_lot_active (lot_id, is_active, slot_type)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS bookings (
    booking_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    customer_id BIGINT UNSIGNED NOT NULL,
    slot_id BIGINT UNSIGNED NOT NULL,
    vehicle_number VARCHAR(20) NOT NULL,
    start_time DATETIME NOT NULL,
    end_time DATETIME NOT NULL,
    total_amount DECIMAL(10,2) NOT NULL,
    hourly_rate_at_booking DECIMAL(10,2) NULL,
    charged_hours INT UNSIGNED NULL,
    booked_slot_type ENUM('car', 'bike', 'ev') NULL,
    status ENUM('confirmed', 'cancelled', 'completed', 'no_show') NOT NULL DEFAULT 'confirmed',
    checked_in_at DATETIME NULL,
    completed_at DATETIME NULL,
    cancelled_at DATETIME NULL,
    cancelled_by BIGINT UNSIGNED NULL,
    status_updated_by BIGINT UNSIGNED NULL,
    status_note VARCHAR(255) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT chk_booking_time CHECK (end_time > start_time),
    CONSTRAINT chk_booking_amount CHECK (total_amount >= 0),
    CONSTRAINT fk_booking_customer FOREIGN KEY (customer_id)
        REFERENCES users(user_id),
    CONSTRAINT fk_booking_slot FOREIGN KEY (slot_id)
        REFERENCES parking_slots(slot_id),
    CONSTRAINT fk_booking_cancelled_by FOREIGN KEY (cancelled_by)
        REFERENCES users(user_id) ON DELETE SET NULL,
    CONSTRAINT fk_booking_status_updated_by FOREIGN KEY (status_updated_by)
        REFERENCES users(user_id) ON DELETE SET NULL,
    INDEX idx_slot_booking_time (slot_id, status, start_time, end_time),
    INDEX idx_customer_bookings (customer_id, created_at),
    INDEX idx_booking_status_start (status, start_time),
    INDEX idx_bookings_created_at (created_at),
    INDEX idx_bookings_vehicle (vehicle_number)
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
    actor_role ENUM('customer', 'operator', 'admin', 'system') NOT NULL DEFAULT 'system',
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

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(50) PRIMARY KEY,
    description VARCHAR(255) NOT NULL,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

INSERT IGNORE INTO schema_migrations (version, description) VALUES
    ('001', 'Initial Smart Parking schema'),
    ('002', 'Booking lifecycle, operator permissions, notifications, and activity logs'),
    ('003', 'Booking snapshot fields (hourly_rate_at_booking, charged_hours, booked_slot_type)'),
    ('004', 'Rename driver role and driver_id identifiers to customer and customer_id');
