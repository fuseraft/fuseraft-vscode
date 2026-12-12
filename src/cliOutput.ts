/** The CLI's printed error as one line: no colors, no ✗ mark, its terminal wrapping undone. */
export function cliErrorText(output: string): string {
    return output
        .replace(/\x1b\[[0-9;]*m/g, '')
        .replace(/\s*\n\s*/g, ' ')
        .replace(/^\s*✗\s*/, '')
        .trim();
}
