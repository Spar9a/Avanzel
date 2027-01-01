// avanzel-tinyasr: TinyASR as a process of its own, so that a crash in it can't take Avanzel down. Avanzel's engine
// (packages/engine/src/voice/tinyasr.ts) starts it, hands it the models and the sound on stdin, and reads the words from stdout. It opens
// no file and no connection, and ends when stdin closes, so it never outlives the app.
//
// stdin, frames: a byte for the kind, a u32 id, a u32 length (little endian), then that many bytes:
//   M  the models: TinyASR's recogniser, Silero VAD and the language detector, each a u32 length and its bytes
//   T  a whole recording, 16 kHz mono f32 samples: its words come back in pieces
//   S  words as they are said begin; A  their next samples; E  they end, and what is left is dropped
// stdout, JSON lines: {"event":"ready"} or {"event":"failed","message":"…"} for M;
//   {"id":1,"lang":"en","pieces":[{"text":"…","start":0.1,"end":1.2}]} for T; {"live":2,"words":"…"} while S runs.
use std::io::{self, Read, Write};
use tinyasr::{lid, Event, Files, Models, Options, Session, Transcription, Word, DEFAULT_BEAM};

const RATE: usize = tinyasr::SAMPLE_RATE as usize;
/// The language words start in before anything was heard.
const FIRST: &str = "en";
/// The detector is believed about little speech only when it is this sure.
const SURE: f32 = 0.8;
/// With this much speech its best guess is believed, sure or not.
const ENOUGH: f32 = 3.0;
/// As words are said, the language is looked at again once this much speech is there.
const LOOKS: [f32; 4] = [2.0, 4.0, 8.0, 16.0];

/// The language to hear in, from the detector's guess about `speech` seconds and the language heard `last`. `live`: a wrong switch is
/// seen as it happens, so only a sure guess moves it, until the last look.
fn choose(guess: Option<(String, f32)>, speech: f32, last: &str, live: bool) -> String {
    match guess {
        Some((lang, p)) if p >= SURE || speech >= if live { LOOKS[2] } else { ENOUGH } => lang,
        _ => last.to_string(),
    }
}

fn joined(words: &[Word]) -> String {
    let mut text = String::new();
    for word in words {
        if !text.is_empty() && !word.join {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
    text
}

fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn say(line: &str) {
    let mut out = io::stdout().lock();
    // Nobody reads any more: the app is gone.
    if writeln!(out, "{line}").and_then(|()| out.flush()).is_err() {
        std::process::exit(0);
    }
}

fn samples(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
}

/// A frame: its kind, its id and its bytes. None once stdin has closed.
fn frame(input: &mut impl Read) -> Option<(u8, u32, Vec<u8>)> {
    let mut head = [0u8; 9];
    input.read_exact(&mut head).ok()?;
    let id = u32::from_le_bytes(head[1..5].try_into().unwrap());
    let size = u32::from_le_bytes(head[5..9].try_into().unwrap()) as u64;
    let mut body = Vec::new();
    (input.take(size).read_to_end(&mut body).ok()? as u64 == size).then_some((head[0], id, body))
}

/// The three parts of an M frame.
fn parts(body: &[u8]) -> Option<[&[u8]; 3]> {
    let mut rest = body;
    let mut next = || {
        let size = u32::from_le_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let part = rest.get(4..4 + size)?;
        rest = &rest[4 + size..];
        Some(part)
    };
    Some([next()?, next()?, next()?])
}

fn load(body: &[u8]) -> Result<(Models, lid::Model), String> {
    let [asr, vad, detector] = parts(body).ok_or("the models did not arrive whole")?;
    let models = Models::load(Files { asr, vad })?;
    let mut detector = lid::Model::from_bytes(detector)?;
    detector.set_vad(vad)?;
    Ok((models, detector))
}

fn guess(detector: &lid::Model, models: &Models, audio: &[f32]) -> (Option<(String, f32)>, f32) {
    let speech: usize = detector.speech_ranges(audio).unwrap_or_default().iter().map(|(from, to)| to - from).sum();
    (if speech == 0 { None } else { detector.detect(audio, &models.langs()) }, speech as f32 / RATE as f32)
}

/// Words as they are said: a session in one language, and the sound so far while that language may still change.
struct Live<'m> {
    id: u32,
    session: Session<'m>,
    lang: String,
    done: Vec<Word>,
    shown: String,
    audio: Vec<f32>,
    looks: usize,
}

fn session<'m>(models: &'m Models, lang: &str) -> Result<Session<'m>, String> {
    let start = std::time::Instant::now();
    let clock: Box<dyn Fn() -> f64> = Box::new(move || start.elapsed().as_secs_f64());
    Session::new(models, lang, Options { clock: Some(clock), beam: 1, low_cpu: true, ..Options::default() })
}

impl<'m> Live<'m> {
    fn new(id: u32, models: &'m Models, lang: &str) -> Result<Live<'m>, String> {
        Ok(Live { id, session: session(models, lang)?, lang: lang.to_string(), done: Vec::new(), shown: String::new(), audio: Vec::new(), looks: 0 })
    }

    fn hear(&mut self, sound: &[f32]) -> Option<String> {
        let mut now = None;
        for event in self.session.push(sound) {
            match event {
                Event::Commit(words) => self.done.extend(words),
                Event::Replace(words) => self.done = words,
                Event::Partial { open, tail } => now = Some([open, tail].concat()),
                Event::Eou { .. } => continue,
            }
        }
        let text = joined(&[self.done.clone(), now?].concat());
        (!text.is_empty() && text != self.shown).then(|| {
            self.shown = text.clone();
            text
        })
    }

    fn add(&mut self, sound: &[f32], models: &'m Models, detector: &lid::Model) -> Result<Option<String>, String> {
        if self.looks < LOOKS.len() {
            self.audio.extend_from_slice(sound);
            let due = (LOOKS[self.looks] * RATE as f32) as usize;
            // Cheap first: there can't be more speech than sound.
            if self.audio.len() >= due {
                let (found, speech) = guess(detector, models, &self.audio);
                if speech >= LOOKS[self.looks] {
                    self.looks += 1;
                    let lang = choose(found, speech, &self.lang, true);
                    if lang != self.lang {
                        self.session = session(models, &lang)?;
                        self.lang = lang;
                        self.done.clear();
                        let all = std::mem::take(&mut self.audio);
                        let words = self.hear(&all);
                        self.audio = all;
                        return Ok(words);
                    }
                }
            }
        } else if !self.audio.is_empty() {
            self.audio = Vec::new();
        }
        Ok(self.hear(sound))
    }
}

fn whole(models: &Models, lang: &str, sound: &[f32]) -> Result<Vec<String>, String> {
    let mut recording = Transcription::new(models, lang, DEFAULT_BEAM)?;
    recording.push(sound);
    recording.finish();
    Ok(recording
        .filter_map(|words| {
            let (first, last) = (words.first()?, words.last()?);
            Some(format!("{{\"text\":{},\"start\":{:.2},\"end\":{:.2}}}", quoted(&joined(&words)), first.start, last.end))
        })
        .collect())
}

fn main() {
    let mut input = io::stdin().lock();
    let Some((b'M', _, body)) = frame(&mut input) else { return };
    let (models, detector) = match load(&body) {
        Ok(loaded) => loaded,
        Err(why) => return say(&format!("{{\"event\":\"failed\",\"message\":{}}}", quoted(&why))),
    };
    drop(body);
    say("{\"event\":\"ready\"}");
    let mut last = FIRST.to_string();
    let mut live: Option<Live> = None;
    while let Some((kind, id, body)) = frame(&mut input) {
        let outcome = match kind {
            b'T' => {
                let sound = samples(&body);
                let (found, speech) = guess(&detector, &models, &sound);
                let lang = choose(found, speech, &last, false);
                whole(&models, &lang, &sound).map(|pieces| {
                    say(&format!("{{\"id\":{id},\"lang\":{},\"pieces\":[{}]}}", quoted(&lang), pieces.join(",")));
                    last = lang;
                })
            }
            b'S' => Live::new(id, &models, &last).map(|begun| live = Some(begun)),
            b'A' => match live.as_mut().filter(|now| now.id == id) {
                Some(now) => now.add(&samples(&body), &models, &detector).map(|words| {
                    if let Some(words) = words {
                        say(&format!("{{\"live\":{id},\"words\":{}}}", quoted(&words)));
                    }
                }),
                None => Ok(()),
            },
            b'E' => {
                live = live.filter(|now| now.id != id);
                Ok(())
            }
            _ => Ok(()),
        };
        if let Err(why) = outcome {
            say(&format!("{{\"id\":{id},\"error\":{}}}", quoted(&why)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(lang: &str, p: f32) -> Option<(String, f32)> {
        Some((lang.to_string(), p))
    }

    #[test]
    fn a_recording_is_heard_in_the_detected_language_unless_it_is_short_and_unsure() {
        assert_eq!(choose(found("ru", 0.5), 3.0, "en", false), "ru");
        assert_eq!(choose(found("ru", 0.5), 1.0, "en", false), "en");
        assert_eq!(choose(found("ru", 0.9), 1.0, "en", false), "ru");
        assert_eq!(choose(None, 0.0, "uk", false), "uk");
    }

    #[test]
    fn words_being_said_change_language_only_when_it_is_sure_or_much_was_said() {
        assert_eq!(choose(found("ru", 0.5), 4.0, "en", true), "en");
        assert_eq!(choose(found("ru", 0.8), 2.0, "en", true), "ru");
        assert_eq!(choose(found("ru", 0.5), 8.0, "en", true), "ru");
    }

    #[test]
    fn frames_are_read_whole_or_not_at_all() {
        let mut bytes = vec![b'T'];
        bytes.extend(7u32.to_le_bytes());
        bytes.extend(4u32.to_le_bytes());
        bytes.extend(0.5f32.to_le_bytes());
        let (kind, id, body) = frame(&mut &bytes[..]).unwrap();
        assert_eq!((kind, id, samples(&body)), (b'T', 7, vec![0.5]));
        assert!(frame(&mut &bytes[..11]).is_none());
        assert!(frame(&mut &[][..]).is_none());
    }

    #[test]
    fn models_that_arrive_short_are_refused() {
        assert!(parts(&[1, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0]).is_some());
        assert!(parts(&[5, 0, 0, 0, 9]).is_none());
    }

    #[test]
    fn words_are_quoted_for_json() {
        assert_eq!(quoted("say \"hi\"\n\\"), "\"say \\\"hi\\\"\\u000a\\\\\"");
    }
}
