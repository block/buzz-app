# Apple on-device speech

Speech to text on your Mac with Apple's on-device speech recognition. Your audio never leaves your Mac.

## Getting started

1. Use a Mac with macOS 26 or later, set to a language Apple's speech recognition supports.
2. Dictate as usual. **Apple (on-device)** is the default speech provider on such a Mac. To use another, choose it in **Settings → Speech to text**.
3. Buzz downloads Apple's speech model for your language in the background the first time. Until it's ready, **Apple (on-device)** isn't listed and Buzz uses your other provider. If the download fails, Buzz tries again later. The first time you dictate, macOS asks for microphone access.

Once you choose a provider, Buzz keeps using it: if on-device speech can't listen, it says why instead of sending your audio anywhere else.
