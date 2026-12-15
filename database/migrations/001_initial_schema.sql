-- Migration 001: Initial Baseline Schema
-- Safe to run on an empty database.

CREATE DATABASE IF NOT EXISTS smart_parking_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE smart_parking_db;

CREATE TABLE IF NOT EXISTS users (
    user_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    phone VARCHAR(20),
    role ENUM('driver', 'operator', 'admin') NOT NULL DEFAULT 'driver',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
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
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_parking_lot_rate CHECK (hourly_rate > 0),
    CONSTRAINT fk_lot_operator FOREIGN KEY (operator_id)
        REFERENCES users(user_id) ON DELETE SET NULL,
    INDEX idx_lots_city_active (city, is_active)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS parking_slots (
    slot_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    lot_id BIGINT UNSIGNED NOT NULL,
    slot_number VARCHAR(20) NOT NULL,
    slot_type ENUM('car', 'bike', 'ev') NOT NULL DEFAULT 'car',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE KEY uq_lot_slot_number (lot_id, slot_number),
    CONSTRAINT fk_slot_lot FOREIGN KEY (lot_id)
        REFERENCES parking_lots(lot_id) ON DELETE CASCADE,
    INDEX idx_slots_lot_active (lot_id, is_active, slot_type)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS bookings (
    booking_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    driver_id BIGINT UNSIGNED NOT NULL,
    slot_id BIGINT UNSIGNED NOT NULL,
    vehicle_number VARCHAR(20) NOT NULL,
    start_time DATETIME NOT NULL,
    end_time DATETIME NOT NULL,
    total_amount DECIMAL(10,2) NOT NULL,
    status ENUM('confirmed', 'cancelled', 'completed', 'no_show') NOT NULL DEFAULT 'confirmed',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_booking_time CHECK (end_time > start_time),
    CONSTRAINT chk_booking_amount CHECK (total_amount >= 0),
    CONSTRAINT fk_booking_driver FOREIGN KEY (driver_id)
        REFERENCES users(user_id),
    CONSTRAINT fk_booking_slot FOREIGN KEY (slot_id)
        REFERENCES parking_slots(slot_id),
    INDEX idx_slot_booking_time (slot_id, status, start_time, end_time),
    INDEX idx_driver_bookings (driver_id, created_at),
    INDEX idx_booking_status_start (status, start_time)
) ENGINE=InnoDB;
