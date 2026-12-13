# Third-party notices

`gateway/src/work-time.js` and the method in `gateway/src/limits-reader.js` come from
`src/lib/work-report.js` and `server/limits.js` of the companion desktop AI MONITOR, a fork of
Session Observer (https://github.com/Ax-For/session-observer). Those two files were added in the
fork and are not part of the upstream project. One token-counting rule in
`gateway/src/collectors/projects.js` follows upstream `shared/observer-core.js`. The fork keeps
the upstream license:

MIT License

Copyright (c) 2026 Ax-For

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

`android/gradlew` and `gradle-wrapper.jar` come from Gradle (Apache-2.0). The app is built
with AndroidX, Jetpack Compose and Kotlin (Apache-2.0), downloaded at build time.
