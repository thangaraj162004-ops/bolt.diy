import { PublishError, type UploadFile } from './client';
import { pathProblem } from './limits';
import type { WebContainer } from '~/lib/webcontainer/types';

/**
 * Builds the open project in the browser preview (`npm run build`, which writes
 * dist/index.html with everything inlined) and reads the files to publish:
 * everything in dist/, plus the files in public/ that dist does not have
 * (pictures linked as /logo.png), as Vite does.
 */

/** The preview runtime calls used here (a small part of ~/lib/webcontainer/types). */
export type BuildRuntime = Pick<WebContainer, 'spawn' | 'fs'>;

export interface CollectedSite {
  files: UploadFile[];

  /** Real bytes before base64. */
  totalBytes: number;

  /** Files left out because their type cannot be published (for example .mp4). */
  skipped: string[];
}

/** The first useful line of a failed build's output, for the error message. */
export function firstErrorLine(output: string): string {
  // terminal colour codes out; one line per line

  const lines = output
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const failedAt = lines.findIndex((line) => /^build failed:?$/i.test(line) || /^Build failed:/i.test(line));

  const afterFailed =
    failedAt >= 0 ? lines.slice(failedAt + 1).find((line) => !/^Build failed/i.test(line)) : undefined;

  const sameLine = failedAt >= 0 ? lines[failedAt].replace(/^Build failed:?\s*/i, '') : '';
  const errorLine = lines.find((line) => /\berror\b/i.test(line) && !/^Building\b/i.test(line));
  const line = sameLine || afterFailed || errorLine || lines.at(-1) || 'The site could not be built.';

  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** Runs `npm run build` and throws a build_failed PublishError with the first error line if it fails. */
export async function runBuild(runtime: BuildRuntime): Promise<void> {
  const process = await runtime.spawn('npm', ['run', 'build']);

  let output = '';

  const reading = process.output
    .pipeTo(
      new WritableStream({
        write(chunk) {
          output += chunk;
        },
      }),
    )
    .catch(() => undefined);

  const exitCode = await process.exit;
  await reading;

  if (exitCode !== 0) {
    throw new PublishError('build_failed', firstErrorLine(output));
  }
}

/** Base64 of a file's bytes, by the browser's own encoder (no loop over the bytes). */
export function toBase64(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes as BlobPart]));
  });
}

/** Every file under `dir` (relative paths inside it); a missing folder has none. */
async function listFiles(runtime: BuildRuntime, dir: string, prefix = ''): Promise<string[]> {
  let entries;

  try {
    entries = await runtime.fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files: string[] = [];

  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      files.push(...(await listFiles(runtime, `${dir}/${entry.name}`, relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }

  return files;
}

/** Reads dist/ (and public/ files dist lacks) as upload files. */
export async function collectSiteFiles(runtime: BuildRuntime): Promise<CollectedSite> {
  const sources = new Map<string, string>();

  for (const path of await listFiles(runtime, 'public')) {
    sources.set(path, `public/${path}`);
  }

  // dist wins over public for the same path
  for (const path of await listFiles(runtime, 'dist')) {
    sources.set(path, `dist/${path}`);
  }

  const files: UploadFile[] = [];
  const skipped: string[] = [];

  let totalBytes = 0;

  for (const [path, source] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    if (pathProblem(path)) {
      skipped.push(path);
      continue;
    }

    const bytes = await runtime.fs.readFile(source);
    totalBytes += bytes.byteLength;
    files.push({ path, contentBase64: await toBase64(bytes) });
  }

  return { files, totalBytes, skipped };
}
