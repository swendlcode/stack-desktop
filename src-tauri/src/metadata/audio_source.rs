//! Opening an audio file for symphonia, with one repair on the way in.
//!
//! Every probe in this app goes through here, because a file symphonia
//! refuses is a file that neither plays nor draws a waveform, and those are
//! two separate code paths that have to agree about what is playable.
//!
//! The repair is for a WAV header that is unusual rather than wrong.
//! `symphonia-format-riff`'s `read_pcm_fmt` accepts a `fmt ` chunk of exactly
//! 16, 18 or 40 bytes and calls anything else malformed. A 20-byte PCM `fmt `
//! chunk — `cbSize` present and zero, followed by two bytes of padding — is
//! valid, and the Native Instruments / Maschine libraries are full of them.
//! QuickLook, Ableton and every other player skip the extra bytes; Stack
//! played silence and drew an empty box (issue #21).
//!
//! So a file that fails the ordinary probe is read into memory, its chunks
//! are copied out with the `fmt ` chunk rewritten to its canonical 16 bytes,
//! and the probe is tried again on that. The happy path never touches this:
//! it is a fallback, so a normal file is still streamed off disk and costs
//! nothing.

use std::fs::File;
use std::io::Cursor;
use std::path::Path;

use symphonia::core::formats::FormatOptions;
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::{Hint, ProbeResult};

use crate::error::{Result, StackError};

/// A repair reads the whole file into memory, so there has to be a ceiling.
/// Nothing in a sample library comes close; a mislabelled disk image might.
const MAX_REPAIR_BYTES: u64 = 256 * 1024 * 1024;

/// The canonical length of a PCM `fmt ` chunk, and the one symphonia is
/// happiest with.
const CANONICAL_FMT_LEN: usize = 16;

/// Probe `path`, repairing a WAV header symphonia refuses but other players
/// accept.
pub fn probe(path: &Path) -> Result<ProbeResult> {
    let first = match probe_source(path, Box::new(File::open(path)?)) {
        Ok(probed) => return Ok(probed),
        Err(e) => e,
    };

    let Some(bytes) = repaired_wav(path) else {
        return Err(first);
    };

    match probe_source(path, Box::new(Cursor::new(bytes))) {
        Ok(probed) => {
            tracing::debug!("repaired wav fmt chunk for {}", path.display());
            Ok(probed)
        }
        // The repair did not help, so the file's real problem is whatever the
        // first attempt reported. Reporting the second sends whoever reads the
        // log after the wrong thing.
        Err(_) => Err(first),
    }
}

fn probe_source(path: &Path, source: Box<dyn MediaSource>) -> Result<ProbeResult> {
    let stream = MediaSourceStream::new(source, Default::default());

    // The extension is a hint, not a decision: symphonia probes the bytes and
    // a mislabelled file still decodes.
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    symphonia::default::get_probe()
        .format(
            &hint,
            stream,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| StackError::Other(format!("probe: {e}")))
}

fn repaired_wav(path: &Path) -> Option<Vec<u8>> {
    if std::fs::metadata(path).ok()?.len() > MAX_REPAIR_BYTES {
        return None;
    }
    rewrite_fmt(&std::fs::read(path).ok()?)
}

/// One chunk of a RIFF file: its four-byte id and where its payload sits.
struct Chunk {
    id: [u8; 4],
    start: usize,
    len: usize,
}

/// Walk the chunk list. A chunk whose declared size runs off the end is kept
/// at whatever length is actually there and ends the walk — a truncated `data`
/// chunk is still most of a sample, and throwing it away would turn a file
/// that half works into one that does not work at all.
fn chunks(bytes: &[u8]) -> Vec<Chunk> {
    let mut out = Vec::new();
    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let id = [bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]];
        let size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        let start = pos + 8;
        let len = size.min(bytes.len() - start);
        out.push(Chunk { id, start, len });
        if len < size {
            break;
        }
        // RIFF chunks are padded to an even length, and the pad byte is not
        // counted in the size.
        pos = start + size + (size & 1);
    }
    out
}

/// Rebuild `bytes` with a canonical `fmt ` chunk, or `None` when there is
/// nothing here this can fix.
fn rewrite_fmt(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }

    let parsed = chunks(bytes);
    let fmt_idx = parsed.iter().position(|c| &c.id == b"fmt ")?;
    let fmt = &parsed[fmt_idx];

    // Lengths symphonia already takes. If one of these failed the probe, the
    // file's problem is somewhere else and rewriting the header would only
    // hide it.
    if matches!(fmt.len, 16 | 18 | 40) || fmt.len < CANONICAL_FMT_LEN {
        return None;
    }

    // Only the uncompressed forms have a canonical 16-byte header to fall back
    // to. Extensible (0xFFFE) genuinely needs its 40 bytes, and a compressed
    // format needs its extension data to be decodable at all, so neither of
    // those is ours to trim.
    let tag = u16::from_le_bytes([bytes[fmt.start], bytes[fmt.start + 1]]);
    if !matches!(tag, 1 | 3) {
        return None;
    }

    // No audio, nothing worth rebuilding.
    if !parsed.iter().any(|c| &c.id == b"data") {
        return None;
    }

    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&0u32.to_le_bytes()); // patched once the length is known
    out.extend_from_slice(b"WAVE");

    for (i, c) in parsed.iter().enumerate() {
        let len = if i == fmt_idx { CANONICAL_FMT_LEN } else { c.len };
        out.extend_from_slice(&c.id);
        out.extend_from_slice(&(len as u32).to_le_bytes());
        out.extend_from_slice(&bytes[c.start..c.start + len]);
        if len % 2 == 1 {
            out.push(0);
        }
    }

    let riff_len = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&riff_len.to_le_bytes());
    Some(out)
}

/// Shared with `decode`'s tests, which need the same broken file to prove
/// that it now plays.
#[cfg(test)]
/// A real WAV, written by hound, with its 16-byte `fmt ` chunk widened to
/// `fmt_len` and a trailing junk chunk after `data` — the shape of the
/// Maschine files in issue #21.
pub(crate) fn wav_with_fmt_len(fmt_len: usize, trailing: Option<&[u8; 4]>) -> Vec<u8> {
    let mut data = Vec::new();
    {
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 44_100,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let cursor = Cursor::new(&mut data);
        let mut writer = hound::WavWriter::new(cursor, spec).expect("writer");
        for f in 0..4_410 {
            let v = (f as f64 / 44_100.0 * 440.0 * std::f64::consts::TAU).sin();
            let s = (v * 16_000.0) as i16;
            writer.write_sample(s).expect("write");
            writer.write_sample(s).expect("write");
        }
        writer.finalize().expect("finalize");
    }

    let parsed = chunks(&data);
    let fmt = parsed
        .iter()
        .find(|c| &c.id == b"fmt ")
        .expect("hound wrote a fmt chunk");
    assert_eq!(fmt.len, 16, "hound should write a canonical fmt chunk");

    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    for c in &parsed {
        if &c.id == b"fmt " {
            out.extend_from_slice(&c.id);
            out.extend_from_slice(&(fmt_len as u32).to_le_bytes());
            out.extend_from_slice(&data[c.start..c.start + 16]);
            out.resize(out.len() + (fmt_len - 16), 0);
            if fmt_len % 2 == 1 {
                out.push(0);
            }
        } else {
            out.extend_from_slice(&c.id);
            out.extend_from_slice(&(c.len as u32).to_le_bytes());
            out.extend_from_slice(&data[c.start..c.start + c.len]);
            if c.len % 2 == 1 {
                out.push(0);
            }
        }
    }
    if let Some(id) = trailing {
        out.extend_from_slice(id);
        out.extend_from_slice(&4u32.to_le_bytes());
        out.extend_from_slice(b"junk");
    }
    let riff_len = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&riff_len.to_le_bytes());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probes(bytes: &[u8]) -> bool {
        probe_source(
            Path::new("sample.wav"),
            Box::new(Cursor::new(bytes.to_vec())),
        )
        .is_ok()
    }

    /// The bug, stated as a test: symphonia refuses this file, and the rewrite
    /// is what makes it readable.
    #[test]
    fn a_twenty_byte_fmt_chunk_is_refused_and_then_repaired() {
        let broken = wav_with_fmt_len(20, Some(b"AFAn"));
        assert!(!probes(&broken), "symphonia accepted a 20-byte fmt chunk");

        let fixed = rewrite_fmt(&broken).expect("rewrite");
        assert!(probes(&fixed), "the repaired header still would not probe");
    }

    /// The repair keeps the audio and the chunks around it, so a file that
    /// came back is the same file.
    #[test]
    fn the_repair_preserves_every_other_chunk() {
        let broken = wav_with_fmt_len(20, Some(b"AFAn"));
        let fixed = rewrite_fmt(&broken).expect("rewrite");

        let before = chunks(&broken);
        let after = chunks(&fixed);
        assert_eq!(before.len(), after.len());
        for (b, a) in before.iter().zip(after.iter()) {
            assert_eq!(b.id, a.id);
            if &a.id == b"fmt " {
                assert_eq!(a.len, 16);
            } else {
                assert_eq!(b.len, a.len, "chunk {:?} changed length", a.id);
                assert_eq!(&broken[b.start..b.start + b.len], &fixed[a.start..a.start + a.len]);
            }
        }
    }

    /// A header symphonia already accepts must come back untouched, or the
    /// fallback starts rewriting files that were never broken.
    #[test]
    fn headers_symphonia_accepts_are_left_alone() {
        for len in [16usize, 18, 40] {
            let wav = wav_with_fmt_len(len, None);
            assert!(rewrite_fmt(&wav).is_none(), "rewrote a {len}-byte fmt chunk");
        }
    }

    #[test]
    fn not_a_wav_is_not_repaired() {
        assert!(rewrite_fmt(b"").is_none());
        assert!(rewrite_fmt(&vec![0u8; 4096]).is_none());
        assert!(rewrite_fmt(b"RIFF\0\0\0\0AVI LIST").is_none());
    }

    /// The declared size of the last chunk running past the end of the file is
    /// a truncated download, not a reason to lose the sample.
    #[test]
    fn a_truncated_data_chunk_still_yields_a_readable_file() {
        let mut broken = wav_with_fmt_len(20, None);
        broken.truncate(broken.len() - 2_000);
        let fixed = rewrite_fmt(&broken).expect("rewrite");
        assert!(probes(&fixed));
    }
}
