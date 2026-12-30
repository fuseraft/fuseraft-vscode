import * as fs from 'fs';
import * as path from 'path';

const IMAGE_TYPES: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

/** The largest attached image the chat previews: past it, the chip shows only the file's name. */
export const MAX_THUMB_BYTES = 10 * 1024 * 1024;

/** An attached image file as a data URL for its chip's preview, or undefined if it isn't an image the chat sends or can't be read. */
export async function imageDataUrl(file: string, maxBytes = MAX_THUMB_BYTES): Promise<string | undefined> {
    const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
    if (!type) { return undefined; }
    try {
        const stat = await fs.promises.stat(file);
        if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes) { return undefined; }
        const bytes = await fs.promises.readFile(file);
        return `data:${type};base64,${bytes.toString('base64')}`;
    } catch {
        return undefined;
    }
}
