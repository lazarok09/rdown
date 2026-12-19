//! Intentionally empty offline stub for `intel-mkl-src`.
//!
//! `pocket-tts` unconditionally declares `intel-mkl-src` on non-WASM targets
//! even when its `mkl` feature is disabled, and the upstream crate's `build.rs`
//! attempts to fetch a remote OCI archive from `ghcr.io` at build time.
//! `rdown` uses Candle's pure-Rust `gemm` backend and never links MKL.
