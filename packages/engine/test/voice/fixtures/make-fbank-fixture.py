"""Writes fbank-kaldi.f32: Kaldi's 80-band log mel filterbank of a test signal, by kaldi-native-fbank itself.

The signal is 1 s at 16 kHz of 0.3·sin(2π·220·t) + 0.2·sin(2π·1375·t) plus 0.05 of Park–Miller noise (seed 7, each draw
x / 2147483647 − 0.5), as float32. Kaldi's defaults but dither 0, as CAM++ was trained on (torchaudio.compliance.kaldi.fbank).
The file holds the frames row by row as little-endian float32; fbank.test.ts builds the same signal and expects fbank() to match.
Run from anywhere:

    uv run --no-project --with kaldi-native-fbank --with numpy python -I packages/engine/test/voice/fixtures/make-fbank-fixture.py
"""

from pathlib import Path

import kaldi_native_fbank as knf
import numpy as np

RATE = 16_000
state = 7
noise = []
for _ in range(RATE):
    state = state * 16807 % 2147483647
    noise.append(state / 2147483647 - 0.5)
t = np.arange(RATE) / RATE
signal = (0.3 * np.sin(2 * np.pi * 220 * t) + 0.2 * np.sin(2 * np.pi * 1375 * t) + 0.05 * np.array(noise)).astype(np.float32)

opts = knf.FbankOptions()
opts.frame_opts.dither = 0
opts.frame_opts.samp_freq = RATE
opts.mel_opts.num_bins = 80
fbank = knf.OnlineFbank(opts)
fbank.accept_waveform(RATE, signal.tolist())
fbank.input_finished()
frames = np.array([fbank.get_frame(i) for i in range(fbank.num_frames_ready)], dtype="<f4")
frames.tofile(Path(__file__).with_name("fbank-kaldi.f32"))
