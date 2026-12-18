import type { AssetType } from '../types';

export function getExtension(path: string): string {
  const idx = path.lastIndexOf('.');
  if (idx < 0) return '';
  return path.slice(idx + 1).toLowerCase();
}

export function getFilename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function classifyExtension(ext: string): AssetType | null {
  const e = ext.toLowerCase();
  if (['wav', 'aif', 'aiff', 'mp3', 'flac', 'ogg'].includes(e)) return 'sample';
  if (['mid', 'midi'].includes(e)) return 'midi';
  if (['fxp', 'nmsv', 'h2p', 'spf'].includes(e)) return 'preset';
  if (['als'].includes(e)) return 'project';
  return null;
}

/**
 * The folder a file sits in, or null when there is nothing above it.
 *
 * This is how a pack root is derived for artwork and for the icon a drag
 * carries, which is why it had grown four copies — the row, the player bar,
 * the title-bar chip and the player-bar waveform all need it. Windows paths
 * arrive with backslashes, so they are normalised first.
 */
export function parentDir(path: string): string | null {
  const parts = path.replace(/\\/g, '/').split('/');
  parts.pop();
  return parts.join('/') || null;
}
