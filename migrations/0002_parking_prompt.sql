-- Set once the booker has been asked where they parked, so each booking asks at most once.
ALTER TABLE bookings ADD COLUMN parking_prompt_sent INTEGER NOT NULL DEFAULT 0;
