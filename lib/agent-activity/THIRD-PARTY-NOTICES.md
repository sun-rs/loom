# Third-party notices

`kimi-wire-migrations.mjs` adapts five wire migrations from MoonshotAI/kimi-code, Kimi Code 2.8.1, commit `62402f173c5a838a1c1f8fa263b637a22486fa39`. Upstream source paths below are relative to `packages/agent-core-v2/src/wire/migration/`. SHA-256 values cover complete upstream files before adaptation. [Upstream repository](https://github.com/MoonshotAI/kimi-code/tree/62402f173c5a838a1c1f8fa263b637a22486fa39)

| Upstream file | Adapted lines | SHA-256 |
| --- | --- | --- |
| `v1.1.ts` | 22–46 | `7862e1faf89f2845f3bdb0df58ce516daf425966f85dd8e577ac3043e7ca0c54` |
| `v1.2.ts` | 20–58 | `3ef8ed483cd6ab2356707aa4427f560d5bf58ef33c078c32b77223920d36f773` |
| `v1.3.ts` | 3–9 | `f45a05e10b7131a6626215f0dc6ab6e76281eb2006ee16e56ce1f60f292c8c0c` |
| `v1.4.ts` | 46–112 | `3f5afeca4371e5390fe5ea457972c427cb7f55e6820e040af2df6259ed943a66` |
| `v1.5.ts` | 3–21 | `664a36be25da6c7bde07d6723c4e049645f70d92cd69342cf7e07e6b111767e0` |
| `LICENSE` | 1–21 | `23cc68e17992e0b512ae2e80afc5787d7d8e0fbfbdb4fff54ec0245508fa400e` |

The ESM adaptation removes TypeScript types and the service-level migration registry. It guards malformed legacy tool calls and approvals and restricts action lookups to the upstream table's own keys. Valid wire records retain the upstream transformations. [Migration files](https://github.com/MoonshotAI/kimi-code/tree/62402f173c5a838a1c1f8fa263b637a22486fa39/packages/agent-core-v2/src/wire/migration)

## MIT license

```text
MIT License

Copyright (c) 2026 Moonshot AI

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
```

[Upstream LICENSE](https://github.com/MoonshotAI/kimi-code/blob/62402f173c5a838a1c1f8fa263b637a22486fa39/LICENSE)
