CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS saved_graphs (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  x_values JSONB NOT NULL,
  y_values JSONB NOT NULL,
  chart_type TEXT NOT NULL CHECK (chart_type IN ('scatter', 'line', 'bar', 'histogram')),
  histogram_axis TEXT NOT NULL DEFAULT 'x' CHECK (histogram_axis IN ('x', 'y')),
  saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (jsonb_typeof(x_values) = 'array'),
  CHECK (jsonb_typeof(y_values) = 'array'),
  CHECK (jsonb_array_length(x_values) = jsonb_array_length(y_values))
);

ALTER TABLE saved_graphs
  ADD COLUMN IF NOT EXISTS saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS saved_graphs_user_saved_at_idx
  ON saved_graphs (user_id, saved_at DESC);

CREATE TABLE IF NOT EXISTS datasets (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  x_label TEXT NOT NULL DEFAULT 'X',
  y_label TEXT NOT NULL DEFAULT 'Y',
  x_values JSONB NOT NULL,
  y_values JSONB NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (jsonb_typeof(x_values) = 'array'),
  CHECK (jsonb_typeof(y_values) = 'array'),
  CHECK (jsonb_array_length(x_values) = jsonb_array_length(y_values))
);

ALTER TABLE datasets
  ADD COLUMN IF NOT EXISTS saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS datasets_user_saved_at_idx
  ON datasets (user_id, saved_at DESC);
