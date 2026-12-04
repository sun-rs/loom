import { matchesGlob } from 'node:path';

const protectedFiles = [
  '**/.env*', '**/.env*/**', '**/provider-homes/**',
  '**/memories*', '**/memories*/**', '**/auth.json', '**/credentials.json', '**/.credentials.json',
];
export const isCredentialPath = path => protectedFiles.some(glob => matchesGlob(path.toLowerCase(), glob));
