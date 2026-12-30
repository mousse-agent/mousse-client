# Silero VAD v6.2

`silero_vad_16k.bin` holds the 16 kHz weights of the
[upstream Silero VAD v6.2 model](https://github.com/snakers4/silero-vad/blob/be95df9152c0d7618fa1edfeb296fc3dae32376f/src/silero_vad/data/silero_vad.onnx)
(SHA-256 `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`, the same file the desktop uses), distributed
under the [MIT license](SILERO-LICENSE.txt). `../speechModel.ts` runs them.

The file is 243,585 little-endian float32 values, one array after another as they are in the model: `weight` and `bias` of
`encoder.0` to `encoder.3` (`reparam_conv`), `decoder.rnn.weight_ih`, `weight_hh`, `bias_ih` and `bias_hh`, then `weight` and
`bias` of `decoder.decoder.2`. They are the constants of the branch taken for `sr == 16000`. The model's spectrum is a plain
Hann window and Fourier transform, so its table is computed instead of kept.
