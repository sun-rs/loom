import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

// The original evidence tests expect their temporary root to match realpath (macOS can alias it).
process.env.TMPDIR = realpathSync(tmpdir());
