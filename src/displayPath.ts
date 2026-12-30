import * as os from 'os';
import * as path from 'path';

/** A path as VS Code shows one under the home folder: "~/.fuseraft/settings.json". Elsewhere, unchanged. */
export function tildify(file: string, home = os.homedir()): string {
    if (!home) return file;
    const rel = path.relative(home, file);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~${path.sep}${rel}` : file;
}
