# avanzel-tinyasr

Hears speech with [TinyASR](https://github.com/dkaraush/tinyasr), for the speech model of that name in Settings → Voice. The
engine (`packages/engine/src/voice/tinyasr.ts`) runs it as a process of its own: TinyASR ends its whole process on an internal
error, and here that costs the app nothing but one more try. It opens no file and no connection: the models and the sound come
in on stdin, the words go out on stdout, and it ends when stdin closes. `src/main.rs` describes the frames.

Build: `node apps/mac/scripts/build-tinyasr.mjs` (needs cargo, downloads nothing) makes an Apple silicon binary at
`build/avanzel-tinyasr`. Test: `cargo test --target-dir build/target`.

## The vendored source

`vendor/tinyasr` holds `src/`, `Cargo.toml` and `LICENSE` of TinyASR, unchanged, at commit
`82df8aaa266baacd80f54f80459028dd24e55b31` (1 January 2027). It is copied, not fetched, because its repository is 2 GB, mostly
old model files, and because the project is young: what we ship is what was read and measured.

To move it: read the diff from this commit, copy the same three over, move the weights' commit, sizes and SHA-256 in
`packages/engine/src/voice/models.ts` with it (a recogniser file needs the library version it was made for), run both test
suites, and measure words and energy again against Parakeet before shipping.
