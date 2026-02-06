#!/usr/bin/env python3
"""
Speech-to-Text with Silero VAD + local Whisper for Claude Code dictation.
Captures audio, detects speech, transcribes locally, sends commands to extension.
"""

import os
import re
import sys
import signal
from collections import deque

import numpy as np
import sounddevice as sd
import torch
from faster_whisper import WhisperModel

# Config
SAMPLE_RATE = 16000
CHUNK_DURATION = 512 / 16000  # 32ms chunks (Silero VAD requires exactly 512 samples at 16kHz)
MIN_SPEECH_DURATION = 0.5  # minimum speech length in seconds
PRE_BUFFER_DURATION = 0.3  # seconds of audio to keep before VAD triggers speech start
MIN_SILENCE_MS = 2000  # ms of silence required before speech end is triggered

# Whisper model size: tiny, base, small, medium, large-v3
MODEL_SIZE = os.environ.get("WHISPER_MODEL", "base")

print(f"STT: Loading Whisper model '{MODEL_SIZE}'...")
whisper_model = WhisperModel(MODEL_SIZE, device="auto", compute_type="auto")
print("STT: Whisper model loaded")

# Load Silero VAD
print("STT: Loading Silero VAD...")
torch.set_num_threads(1)
model, utils = torch.hub.load(
    repo_or_dir='snakers4/silero-vad',
    model='silero_vad',
    force_reload=False,
    onnx=False
)
(get_speech_timestamps, save_audio, read_audio, VADIterator, collect_chunks) = utils
vad_iterator = VADIterator(model, sampling_rate=SAMPLE_RATE, min_silence_duration_ms=MIN_SILENCE_MS)
print("STT: Silero VAD loaded")


def transcribe(audio: np.ndarray, language: str = "en") -> str:
    """Transcribe audio using local Whisper."""
    segments, info = whisper_model.transcribe(
        audio,
        language=language,
        beam_size=5,
        vad_filter=False,  # We already did VAD
    )

    text = " ".join(segment.text for segment in segments)
    return text.strip()


# Matches "over" at end of text to trigger submit
SUBMIT_PATTERN = re.compile(r'[\s,.]*(over)[\s.!,]*$', re.IGNORECASE)
AUTO_SUBMIT = os.environ.get("STT_AUTO_SUBMIT", "0") == "1"

def inject_text(text: str):
    """Send text injection commands to the extension via stdout."""
    match = SUBMIT_PATTERN.search(text)
    should_submit = match is not None

    if should_submit:
        text = text[:match.start()].rstrip(" ,.")

    if text:
        print(f"STT_TYPE: {text} ")

    if should_submit or AUTO_SUBMIT:
        print("STT_ENTER")


def main():
    language = os.environ.get("STT_LANGUAGE", "en")

    print(f"STT: Ready (language={language})")
    print("STT: Listening... (Ctrl+C to stop)", flush=True)

    # Audio state
    pre_buffer_len = int(PRE_BUFFER_DURATION / CHUNK_DURATION)
    pre_buffer = deque(maxlen=pre_buffer_len)  # rolling buffer of recent chunks
    audio_buffer = []
    is_speaking = False
    speech_chunks = 0

    min_speech_chunks = int(MIN_SPEECH_DURATION / CHUNK_DURATION)

    def audio_callback(indata, frames, time, status):
        nonlocal audio_buffer, is_speaking, speech_chunks

        if status:
            print(f"STT: Audio status: {status}", file=sys.stderr)

        # Get audio chunk
        chunk = indata[:, 0].copy()

        # Run VAD - returns {'start': n} or {'end': n} at boundaries, None otherwise
        speech_dict = vad_iterator(torch.from_numpy(chunk), return_seconds=False)

        if speech_dict and 'start' in speech_dict:
            is_speaking = True
            speech_chunks = 0
            # Seed buffer with pre-buffer so we don't lose the beginning of speech
            audio_buffer = list(pre_buffer)
            pre_buffer.clear()
            print("\nSTT: Speech started")

        if is_speaking:
            audio_buffer.append(chunk)
            speech_chunks += 1
        else:
            # Keep a rolling window of recent audio for when speech starts
            pre_buffer.append(chunk)

        if speech_dict and 'end' in speech_dict:
            is_speaking = False
            vad_iterator.reset_states()

            if speech_chunks >= min_speech_chunks:
                print("\nSTT: Speech ended, transcribing...")
                audio = np.concatenate(audio_buffer)
                try:
                    text = transcribe(audio, language)
                    if text:
                        print(f"STT: \"{text}\"")
                        inject_text(text)
                    else:
                        print("STT: Empty transcription")
                except Exception as e:
                    print(f"STT: Error: {e}", file=sys.stderr)
            else:
                print("\nSTT: Too short, discarding")

            audio_buffer = []
            speech_chunks = 0

    # Handle Ctrl+C gracefully
    def signal_handler(sig, frame):
        print("\nSTT: Stopping...")
        sys.exit(0)

    signal.signal(signal.SIGINT, signal_handler)
    signal.signal(signal.SIGTERM, signal_handler)

    # Start audio stream
    chunk_samples = int(SAMPLE_RATE * CHUNK_DURATION)

    with sd.InputStream(
        samplerate=SAMPLE_RATE,
        channels=1,
        dtype=np.float32,
        blocksize=chunk_samples,
        callback=audio_callback
    ):
        # Keep running until interrupted
        while True:
            sd.sleep(1000)


if __name__ == "__main__":
    main()
