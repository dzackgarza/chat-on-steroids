import { readFileSync } from 'node:fs';

export const HELPER_SCRIPT = readFileSync(new URL('./helper.ps1', import.meta.url), 'utf8');
