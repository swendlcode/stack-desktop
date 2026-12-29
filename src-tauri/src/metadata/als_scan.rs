//! Streaming reader for Ableton Live sets (`.als`).
//!
//! A set is gzip-compressed XML that commonly unpacks to 30-100+ MB. Only a
//! handful of tags matter for the library, so the XML is walked once through a
//! small fixed buffer instead of being held in memory. Everything here is plain
//! byte handling and behaves the same on macOS and Windows.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, BufRead, Read};

/// Bytes unpacked per step. Memory use per set stays at about this size.
const BUF_BYTES: usize = 256 * 1024;
/// Longest tag that is read reliably across two buffer fills.
const MAX_TAG_BYTES: usize = 8 * 1024;
/// Stop here so a corrupt or hostile file can't unpack without end.
const MAX_XML_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Default, PartialEq)]
pub struct AlsInfo {
    /// Live version without the product name, e.g. "12.1.10".
    pub version: Option<String>,
    pub track_count: u32,
    pub sample_count: u32,
    pub tempo: Option<f32>,
    /// Where the last arrangement clip ends, in beats. None without any clips.
    pub arrangement_beats: Option<f64>,
    /// Root note and "major" / "minor", from the scale chosen in Live.
    pub key: Option<(&'static str, &'static str)>,
    /// VST2, VST3 and Audio Unit names, sorted, without duplicates.
    pub plugins: Vec<String>,
}

/// Read a set from `input`, which may be gzipped or plain XML.
pub fn scan<R: BufRead>(mut input: R) -> io::Result<AlsInfo> {
    let gzipped = input.fill_buf()?.starts_with(&[0x1f, 0x8b]);
    if gzipped {
        scan_xml(flate2::bufread::GzDecoder::new(input).take(MAX_XML_BYTES))
    } else {
        scan_xml(input.take(MAX_XML_BYTES))
    }
}

fn scan_xml<R: Read>(mut xml: R) -> io::Result<AlsInfo> {
    let mut state = State::default();
    let mut buf = vec![0u8; BUF_BYTES];
    let mut len = 0;
    loop {
        let read = match xml.read(&mut buf[len..]) {
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        len += read;
        let eof = read == 0;
        if !eof && len < buf.len() {
            continue;
        }

        // A tag starting this late may be cut off, so it waits for more data.
        let safe = if eof { len } else { len - MAX_TAG_BYTES };
        let mut keep_from = len;
        for start in memchr::memchr_iter(b'<', &buf[..len]) {
            if start >= safe {
                keep_from = start;
                break;
            }
            state.tag(&buf[start + 1..len]);
        }
        if eof {
            break;
        }
        buf.copy_within(keep_from..len, 0);
        len -= keep_from;
    }

    let mut info = state.info;
    info.plugins = state.plugins.into_iter().collect();
    // Many sets only have the key on their clips. The most used one wins.
    info.key = state.set_key.or_else(|| {
        let most_used = state.clip_keys.into_iter().max_by_key(|(_, clips)| *clips);
        most_used.map(|(key, _)| key)
    });
    Ok(info)
}

const NOTES: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];

type Key = (&'static str, &'static str);

#[derive(Default)]
struct State {
    info: AlsInfo,
    plugins: BTreeSet<String>,
    in_tempo: bool,
    /// Inside a track's arrangement clips, as opposed to Session or take-lane ones.
    in_arrangement: bool,
    in_scale: bool,
    scale_root: Option<usize>,
    /// Scales start inside `<Tracks>` for clips, and after it for the set.
    after_tracks: bool,
    set_key: Option<Key>,
    /// How many clips carry each key.
    clip_keys: BTreeMap<Key, u32>,
    in_plugin: bool,
    /// Plugin presets carry a `<Name>` of their own, which is not the plugin's.
    preset_depth: u32,
}

impl State {
    /// `rest` starts right after a `<` and runs to the end of the buffer.
    fn tag(&mut self, rest: &[u8]) {
        // Most tags are irrelevant: decide on the first byte.
        if !matches!(
            rest.first(),
            Some(b'/' | b'A' | b'C' | b'M' | b'N' | b'P' | b'R' | b'S' | b'T' | b'V')
        ) {
            return;
        }
        // No name we look for is longer than this.
        let head = &rest[..rest.len().min(20)];
        let Some(end) = head
            .iter()
            .position(|b| matches!(b, b' ' | b'>' | b'\t' | b'\r' | b'\n'))
        else {
            return;
        };

        match &head[..end] {
            b"Ableton" => {
                self.info.version = attr(rest, b"Creator")
                    .map(|v| v.strip_prefix("Ableton Live ").unwrap_or(&v).to_string());
            }
            b"MidiTrack" | b"AudioTrack" => self.info.track_count += 1,
            b"SampleRef" => self.info.sample_count += 1,
            b"ArrangerAutomation" => self.in_arrangement = true,
            b"/ArrangerAutomation" => self.in_arrangement = false,
            b"CurrentEnd" if self.in_arrangement => {
                if let Some(end) = attr(rest, b"Value")
                    .and_then(|v| v.parse::<f64>().ok())
                    .filter(|e| e.is_finite() && *e > 0.0)
                {
                    let last = self.info.arrangement_beats.unwrap_or(0.0);
                    self.info.arrangement_beats = Some(last.max(end));
                }
            }
            b"/Tracks" => self.after_tracks = true,
            b"ScaleInformation" => {
                self.in_scale = true;
                self.scale_root = None;
            }
            b"/ScaleInformation" => self.in_scale = false,
            // Live 12 writes `Root`, Live 11 `RootNote`.
            b"Root" | b"RootNote" if self.in_scale => {
                self.scale_root = attr(rest, b"Value").and_then(|v| v.parse().ok());
            }
            b"Name" if self.in_scale => {
                if let Some(key) = self.scale_root.and_then(|root| key(root, &attr(rest, b"Value")?)) {
                    if self.after_tracks {
                        self.set_key.get_or_insert(key);
                    } else {
                        *self.clip_keys.entry(key).or_default() += 1;
                    }
                }
            }
            b"Tempo" => self.in_tempo = true,
            b"/Tempo" => self.in_tempo = false,
            b"Manual" if self.in_tempo && self.info.tempo.is_none() => {
                self.info.tempo = attr(rest, b"Value")
                    .and_then(|v| v.parse::<f32>().ok())
                    .filter(|t| t.is_finite() && *t > 0.0);
            }
            b"VstPluginInfo" | b"Vst3PluginInfo" | b"AuPluginInfo" => {
                self.in_plugin = true;
                self.preset_depth = 0;
            }
            b"/VstPluginInfo" | b"/Vst3PluginInfo" | b"/AuPluginInfo" => self.in_plugin = false,
            b"Preset" if self.in_plugin => self.preset_depth += 1,
            b"/Preset" => self.preset_depth = self.preset_depth.saturating_sub(1),
            b"PlugName" | b"Name" if self.in_plugin && self.preset_depth == 0 => {
                if let Some(name) = attr(rest, b"Value").filter(|n| !n.trim().is_empty()) {
                    self.plugins.insert(name);
                }
            }
            _ => {}
        }
    }
}

/// Live 12 numbers its scales, Live 11 names them. Only major and minor are keys
/// here; C major is what Live writes when no scale was chosen, so it says nothing.
fn key(root: usize, scale: &str) -> Option<Key> {
    let scale = match scale {
        "0" | "Major" => "major",
        "1" | "Minor" => "minor",
        _ => return None,
    };
    if (root, scale) == (0, "major") {
        return None;
    }
    Some((NOTES.get(root)?, scale))
}

/// Value of attribute `name` in the tag at the start of `rest`.
fn attr(rest: &[u8], name: &[u8]) -> Option<String> {
    let tag = &rest[..memchr::memchr(b'>', &rest[..rest.len().min(MAX_TAG_BYTES)])?];
    let mut from = 0;
    while let Some(at) = memchr::memmem::find(&tag[from..], name) {
        let start = from + at;
        let after = start + name.len();
        if start > 0 && tag[start - 1].is_ascii_whitespace() && tag[after..].starts_with(b"=\"") {
            let value = &tag[after + 2..];
            let value = &value[..memchr::memchr(b'"', value)?];
            return Some(unescape(&String::from_utf8_lossy(value)));
        }
        from = after;
    }
    None
}

fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Write};

    const SET: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="12.0_12120" Creator="Ableton Live 12.1.10" Revision="x">
	<LiveSet>
		<Tracks>
			<MidiTrack Id="1"><Name><EffectiveName Value="Not a plugin" /></Name>
				<VstPluginInfo Id="0"><PlugName Value="Serum_x64" /></VstPluginInfo>
				<Vst3PluginInfo Id="0">
					<Preset><Vst3Preset Id="1"><Name Value="My preset" /></Vst3Preset></Preset>
					<Name Value="Drum &amp; Bass" />
				</Vst3PluginInfo>
				<Vst3PluginInfo Id="0"><Name Value="Drum &amp; Bass" /></Vst3PluginInfo>
				<MainSequencer>
					<ClipSlotList><ClipSlot><MidiClip Time="0"><CurrentEnd Value="900" /></MidiClip></ClipSlot></ClipSlotList>
					<ClipTimeable><ArrangerAutomation><Events>
						<MidiClip Time="64"><CurrentStart Value="64" /><CurrentEnd Value="348" /></MidiClip>
						<MidiClip Time="0"><CurrentStart Value="0" /><CurrentEnd Value="64" /></MidiClip>
					</Events></ArrangerAutomation></ClipTimeable>
				</MainSequencer>
				<TakeLanes><AudioClip Time="0"><CurrentEnd Value="800" /></AudioClip></TakeLanes>
			</MidiTrack>
			<AudioTrack Id="2">
				<AuPluginInfo Id="0">
					<Name Value="AUDelay" />
					<Manufacturer Value="Apple" />
					<Preset><AuPreset Id="1"><Name Value="Init" /></AuPreset></Preset>
				</AuPluginInfo>
				<SampleRef><FileRef /></SampleRef><SampleRef />
			</AudioTrack>
		</Tracks>
		<MainTrack><Volume><Manual Value="1" /></Volume>
			<Tempo><LomId Value="0" /><Manual Value="174.5" /></Tempo>
			<Other><Manual Value="99" /></Other>
		</MainTrack>
		<ScaleInformation><Root Value="5" /><Name Value="1" /></ScaleInformation>
	</LiveSet>
</Ableton>"#;

    fn expected() -> AlsInfo {
        AlsInfo {
            version: Some("12.1.10".into()),
            track_count: 2,
            sample_count: 2,
            tempo: Some(174.5),
            arrangement_beats: Some(348.0),
            key: Some(("F", "minor")),
            plugins: vec!["AUDelay".into(), "Drum & Bass".into(), "Serum_x64".into()],
        }
    }

    fn gzip(data: &[u8]) -> Vec<u8> {
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        enc.write_all(data).unwrap();
        enc.finish().unwrap()
    }

    /// Hands out a few bytes at a time, like a slow disk would.
    struct Trickle<'a>(&'a [u8]);
    impl Read for Trickle<'_> {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            let n = self.0.len().min(out.len()).min(7);
            out[..n].copy_from_slice(&self.0[..n]);
            self.0 = &self.0[n..];
            Ok(n)
        }
    }

    #[test]
    fn reads_plain_and_gzipped_sets() {
        assert_eq!(scan(SET.as_bytes()).unwrap(), expected());
        assert_eq!(scan(&gzip(SET.as_bytes())[..]).unwrap(), expected());
        assert_eq!(scan(BufReader::new(Trickle(SET.as_bytes()))).unwrap(), expected());
    }

    #[test]
    fn finds_tags_wherever_the_buffer_ends() {
        let at = SET.find("<LiveSet>").unwrap();
        let len = SET.len() - at;
        // Slide the interesting part across the first buffer boundary.
        for shift in (0..len + 64).step_by(11) {
            let pad = " ".repeat(BUF_BYTES - at - len + shift);
            let xml = format!("{}{}{}", &SET[..at], pad, &SET[at..]);
            assert_eq!(scan(xml.as_bytes()).unwrap(), expected(), "shift {shift}");
        }
        for shift in (0..len + 64).step_by(11) {
            let pad = " ".repeat(BUF_BYTES - MAX_TAG_BYTES - at - len + shift);
            let xml = format!("{}{}{}", &SET[..at], pad, &SET[at..]);
            assert_eq!(scan(xml.as_bytes()).unwrap(), expected(), "shift {shift}");
        }
    }

    #[test]
    fn key_comes_from_the_set_then_the_clips_and_never_from_the_default() {
        let scale = |root: &str, name: &str| {
            format!("<ScaleInformation>{root}<Name Value=\"{name}\" /></ScaleInformation>")
        };
        let read = |clips: &str, set: &str| {
            let xml = format!("<Ableton><Tracks>{clips}</Tracks>{set}</Ableton>");
            scan(xml.as_bytes()).unwrap().key
        };
        let default = scale("<Root Value=\"0\" />", "0");
        let a_sharp = scale("<Root Value=\"10\" />", "1");
        let g = scale("<Root Value=\"7\" />", "1");
        let live_11 = scale("<RootNote Value=\"5\" />", "Minor");
        let phrygian = scale("<Root Value=\"7\" />", "5");

        assert_eq!(read(&default, &default), None);
        assert_eq!(read(&g, &a_sharp), Some(("A#", "minor")));
        assert_eq!(read(&format!("{g}{a_sharp}{default}{a_sharp}"), &default), Some(("A#", "minor")));
        assert_eq!(read("", &live_11), Some(("F", "minor")));
        assert_eq!(read("", &phrygian), None);
    }

    #[test]
    fn handles_long_text_without_tags() {
        let xml = SET.replace("<Tracks>", &format!("<Buffer>{}</Buffer><Tracks>", "AB".repeat(BUF_BYTES)));
        assert_eq!(scan(xml.as_bytes()).unwrap(), expected());
    }

    #[test]
    fn a_damaged_set_is_an_error_and_an_empty_one_is_not() {
        let gz = gzip(SET.as_bytes());
        assert!(scan(&gz[..gz.len() / 2]).is_err());
        assert_eq!(scan(&b""[..]).unwrap(), AlsInfo::default());
    }
}
