import fs from 'node:fs';

fs.rmSync('build', {recursive: true, force: true});
