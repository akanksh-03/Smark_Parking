
USE smart_parking_db;

-- Create a sample parking lot
INSERT INTO parking_lots
(name, address, city, description, hourly_rate)
VALUES
(
    'Smart Parking Lot 1',
    'Vidyanagar Campus Location',
    'Hubballi',
    'Sample multi-slot parking facility',
    30.00
);

-- Get the newly created parking lot ID
SET @lot_id = LAST_INSERT_ID();

-- Add parking slots
INSERT INTO parking_slots
(lot_id, slot_number, slot_type)
VALUES
(@lot_id, 'A01', 'car'),
(@lot_id, 'A02', 'car'),
(@lot_id, 'A03', 'car'),
(@lot_id, 'A04', 'car'),
(@lot_id, 'B01', 'bike'),
(@lot_id, 'B02', 'bike');

-- Verify parking data
SELECT * FROM parking_lots;

SELECT * FROM parking_slots;
