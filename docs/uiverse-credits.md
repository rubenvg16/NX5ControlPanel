# Uiverse animation credits

The NX5 interface adapts these MIT-licensed components. They are bundled locally;
no Uiverse scripts or styles are loaded at runtime.

- [Button by adamgiebl (Adam Giebl)](https://uiverse.io/adamgiebl/curly-wombat-58):
  the Drive shortcut's diagonal border sweep. The adaptation uses the NX5 palette,
  preserves the button's accessible label, and animates transforms rather than width.
- [Social card by vinodjangid07 (Vinod Jangid)](https://uiverse.io/vinodjangid07/horrible-eel-23):
  the social buttons' brand-color hover and incoming icon animation.

Motion uses the existing easing token, lasts 150–250 ms, and only runs for precise
pointer hover when reduced motion is not requested. Keyboard focus retains an
immediate, visible state without a decorative animation. Native buttons and links
retain their keyboard behavior. No motion library is required.

## MIT License

Copyright (c) 2026 adamgiebl (Adam Giebl)

Copyright (c) 2026 vinodjangid07 (Vinod Jangid)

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
