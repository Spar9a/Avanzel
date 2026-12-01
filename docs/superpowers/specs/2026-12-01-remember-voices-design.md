# Remember voices: naming the other side of a call

Date: 2026-12-01. Branch `speaker-names`. Status: built, not yet tried on real calls.

## What it does

Avanzel puts a name on the other person of a one-to-one call. Since 2026-12-01 (after 0.12.0) this is
always on, at the owner's call: there is no switch. The consent question before the first call says
the voice is remembered, and Settings → General → Calls has **Forget all voices…**:

1. After the call is transcribed, the "them" stream's segments (Parakeet's own timings) give up to
   30 s of speech. Inside each segment, only the 30 ms frames that carry sound are kept: at least
   -50 dBFS and within 20 dB of the stream's loud frames, with 60 ms kept either side. Each
   segment's sound is cut into pieces of at most 10 s; pieces under 1.5 s are skipped, and less than
   3 s in total gives no voice.

   Why the sound gate (found on the owner's first real calls, 2026-12-01): audio under 25 s is one
   Parakeet segment, so a short call's "them" segment runs over the whole stream, silences and all.
   The first version took the segment's first 10 s, mostly silence. The three calls with one friend
   then scored only 0.21–0.59 against each other, and none was recognised. Measured with the real
   model, 8 s of silence before 2 s of speech dropped the same voice from 0.93 to 0.70. With the gate,
   the same short-call setup is recognised.
2. Each stretch becomes a voice vector (CAM++, 512 numbers, L2-normalised). The stretches are grouped
   greedily at cosine 0.4. If the largest group holds under 80 % of the speech, several people spoke,
   and the call keeps "Them".
3. The group's centroid is compared with the voices kept. At cosine 0.6 or more it is that voice. A
   named voice's name replaces "Them" on every line of the other side, and goes into the capture's
   `speaker` field. Any other voice is kept as unnamed, and the lines say "Unknown speaker".
4. Library asks about one unnamed voice at a time, the newest first. The question gives the app, the
   time, the first words they said, and the name of a named voice that scored 0.45 or more. That name
   is only mentioned; the field starts empty, so a guess is never one press from joining a stranger's
   voice to someone else's.
   **Save name** names the voice. When that name is already kept, the two join as one person.
   **Forget this voice** drops it. The evening review's notification adds a line when voices are
   waiting.

The filing prompt says that a name replacing "Them" came from the voice, and that "Unknown speaker"
is a voice the owner hasn't named yet.

## Decisions

- **Model.** 3D-Speaker CAM++ trained on VoxCeleb (Apache-2.0), sherpa-onnx's ONNX export, pinned on
  Hugging Face (`csukuangfj/speaker-embedding-models` at a8055d6, 29.6 MB, SHA-256 checked). It
  downloads when the setting is turned on, or at the first call's finish if it isn't here yet. A
  failed download skips that call's voice, and the next call tries again.
- **No native library.** Everything runs on the `onnxruntime-node` Avanzel already ships.
  `voice/fbank.ts` is Kaldi's 80-band fbank, mean-normalised. It matches `kaldi-native-fbank` to
  about 1e-4 (checked by `test/voice/fixtures/make-fbank-fixture.py`).
- **Training front end, not sherpa's.** sherpa-onnx computes fbank with `snip_edges=false` and
  `high_freq=-400`. 3D-Speaker trained with torchaudio's Kaldi defaults (`snip_edges=true`, high
  frequency at Nyquist). We follow the training setup: cosine 0.957 against sherpa's embedding, and
  exactly 1.0 with sherpa's two settings swapped in.
- **Several vectors per person,** at most five. A new one is kept only when it is under 0.9 from every
  vector the voice already has, so a headset, a phone and a laptop microphone each get one.
- **Strict threshold:** 0.6, so the app asks rather than guesses. On macOS `say` voices, the same voice
  scored 0.90–0.95 and different voices 0.13–0.54. Real calls through codecs will score lower for one
  person, so tune on the owner's calls.
- **Privacy.** Voiceprints are biometric data (GDPR art. 9 when used to identify someone). They live
  in `<userData>/voices.json`, written atomically with mode 0600, and never in the library, which may
  sync or be shared. Unnamed voices are dropped after 30 days unheard. Turning the setting off deletes
  the file.
- **Cost.** About 0.2 s per call on an M-series Mac, model load included. The model is released after
  each call.

## Not done (for the owner)

- Group calls and in-person meetings need diarization first, so each "them" line can be labelled.
  Today such calls keep "Them".
- Naming a voice doesn't rewrite a capture still in the inbox, or a meeting page already filed. Only
  later calls get the name.
- Calendar attendees as candidates.
- A list of known people in Settings, to rename or forget one person. Today the choice is everything
  or nothing.
- Measuring thresholds on real calls (AirPods, Zoom, FaceTime, phone), and checking the model on
  Russian speech. VoxCeleb is multilingual, but the owner's calls haven't been measured.
- Turning the switch off forgets the voices without asking first.
