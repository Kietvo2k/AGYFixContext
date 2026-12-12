/**
 * @fileoverview Tail-based scanner for Antigravity transcript.jsonl to detect new CHECKPOINT steps
 * and recover primary user goal without loading huge transcripts into memory.
 */

import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';

const DEFAULT_TAIL_BYTES = 262144; // 256 KB
const MAX_TAIL_BYTES = 1048576; // 1 MB

function readTailUtf8(filePath, maxBytes) {
  const st = statSync(filePath);
  if (st.size === 0) return { text: '', full: true };
  const readSize = Math.min(st.size, maxBytes);
  const start = st.size - readSize;
  const buf = Buffer.allocUnsafe(readSize);
  const fd = openSync(filePath, 'r');
  try {
    readSync(fd, buf, 0, readSize, start);
  } finally {
    closeSync(fd);
  }
  let text = buf.toString('utf8');
  if (start > 0) {
    const firstNl = text.indexOf('\n');
    text = firstNl >= 0 ? text.slice(firstNl + 1) : '';
  }
  return { text, full: start === 0 };
}

function readHeadUtf8(filePath, maxBytes = 65536) {
  const st = statSync(filePath);
  if (st.size === 0) return '';
  const readSize = Math.min(st.size, maxBytes);
  const buf = Buffer.allocUnsafe(readSize);
  const fd = openSync(filePath, 'r');
  try {
    readSync(fd, buf, 0, readSize, 0);
  } finally {
    closeSync(fd);
  }
  return buf.toString('utf8');
}

/**
 * Scans the tail of `transcriptPath` backwards for the newest `CHECKPOINT` entry
 * and latest token telemetry.
 * @param {string} transcriptPath
 * @returns {{
 *   latestCheckpoint: { stepIndex: number, createdAt: string, inputTokens: number, cacheReadTokens: number, outputTokens: number } | null,
 *   latestMetrics: { stepIndex: number, inputTokens: number, cacheReadTokens: number, outputTokens: number } | null
 * }}
 */
export function scanTranscriptTail(transcriptPath) {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return { latestCheckpoint: null, latestMetrics: null };
  }

  let latestCheckpoint = null;
  let latestMetrics = null;

  for (const windowBytes of [DEFAULT_TAIL_BYTES, MAX_TAIL_BYTES]) {
    const { text, full } = readTailUtf8(transcriptPath, windowBytes);
    const lines = text.split(/\r?\n/);

    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;
      if (!latestMetrics && line.includes('"input_tokens"')) {
        try {
          const obj = JSON.parse(line);
          if (typeof obj.input_tokens === 'number' || typeof obj.cache_read_tokens === 'number') {
            latestMetrics = {
              stepIndex: Number(obj.step_index ?? -1),
              inputTokens: Number(obj.input_tokens ?? 0),
              cacheReadTokens: Number(obj.cache_read_tokens ?? 0),
              outputTokens: Number(obj.output_tokens ?? 0),
            };
          }
        } catch {
          // ignore malformed line
        }
      }
      if (!latestCheckpoint && line.includes('"CHECKPOINT"')) {
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'CHECKPOINT' && typeof obj.step_index === 'number') {
            latestCheckpoint = {
              stepIndex: obj.step_index,
              createdAt: String(obj.created_at || ''),
              inputTokens: Number(obj.input_tokens ?? 0),
              cacheReadTokens: Number(obj.cache_read_tokens ?? 0),
              outputTokens: Number(obj.output_tokens ?? 0),
            };
          }
        } catch {
          // ignore malformed line
        }
      }
      if (latestCheckpoint && latestMetrics) {
        return { latestCheckpoint, latestMetrics };
      }
    }

    if (full || latestCheckpoint) break;
  }

  return { latestCheckpoint, latestMetrics };
}

/**
 * Recovers the earliest substantive user prompt from the head of `transcriptPath`
 * (used when rebuilding state after corruption).
 * @param {string} transcriptPath
 * @returns {string}
 */
export function recoverFirstUserPrompt(transcriptPath) {
  if (!transcriptPath || !existsSync(transcriptPath)) return '';
  try {
    const head = readHeadUtf8(transcriptPath, 65536);
    for (const rawLine of head.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || !line.includes('"USER_INPUT"')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'USER_INPUT' && typeof obj.content === 'string' && obj.content.trim()) {
          return obj.content.trim();
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return '';
}
