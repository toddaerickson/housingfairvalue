ALTER TABLE monthly_fact ADD COLUMN IF NOT EXISTS existing_home_price DOUBLE PRECISION;

INSERT INTO series (id, label, unit, frequency, notes)
VALUES (
    'HOSMEDUSM052N', 'Median sale price of existing homes', 'USD', 'M',
    'National Association of Realtors via FRED. Not seasonally adjusted.'
)
ON CONFLICT (id) DO UPDATE SET
    label = EXCLUDED.label, unit = EXCLUDED.unit,
    frequency = EXCLUDED.frequency, notes = EXCLUDED.notes;
