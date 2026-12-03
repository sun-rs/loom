#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'

await tsImport('./loom-pty-mirror.ts', import.meta.url)
