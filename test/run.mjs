// author: kodeholic (powered by Claude)
// 1층 러너 — test/*.test.ts 를 esbuild 로 묶어 node:test 로 돌린다.
// SDK 소스가 쓰는 .js 접미 import 를 번들러가 풀어 준다.
import { build } from 'esbuild'
import { readdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
// 인자를 주면 이름에 그 말이 든 파일만(예: node test/run.mjs api err) — 게이트는 인자 없이 전량
const only = process.argv.slice(2)
const entries = readdirSync(here).filter((f) => f.endsWith('.test.ts') && (!only.length || only.some((o) => f.includes(o)))).map((f) => join(here, f))
if (entries.length === 0) {
  console.error('test/ 밑에 *.test.ts 가 없다')
  process.exit(1)
}

// 규격 벡터는 형제 저장소에 있다 — 번들이 임시 디렉터리에서 도니 자리를 묶을 때 박는다.
const vectors = process.env.OXLENS_SPEC_VECTORS ?? resolve(here, '..', '..', 'oxlens-spec', 'vectors')

const out = mkdtempSync(join(tmpdir(), 'oxsdk-test-'))
await build({
  entryPoints: entries,
  bundle: true,
  format: 'esm',
  platform: 'node',
  outdir: out,
  outExtension: { '.js': '.mjs' },
  sourcemap: 'inline',
  define: {
    // ★디버그 빌드 — 실행 중 불변식 점검기를 켠다(SDK:IMPL-LINK-PROJECTION 「디버그 빌드 · 시험」 · 배포본 tsc 엔 없다)
    __OXLENS_DEBUG__: 'true',
    __SPEC_VECTORS__: JSON.stringify(vectors),
    __SDK_SRC__: JSON.stringify(resolve(here, '..', 'src')),
    __LEDGER_IR__: JSON.stringify(process.env.OXLENS_LEDGER_IR ?? resolve(here, '..', '..', '..', 'context', 'spec', 'protocol', 'out', 'ir.json')),
  },
})

const built = readdirSync(out).filter((f) => f.endsWith('.mjs')).map((f) => join(out, f))
// 한 시험의 시한 — 걸린 시험이 게이트를 붙잡지 않고 실패로 드러나게(기본 60초)
const timeout = process.env.OXSDK_TEST_TIMEOUT ?? '60000'
// 게이트가 수를 기록하게 TAP 도 파일로 낸다(OXSDK_TEST_TAP · scripts/gate.mjs — 커밋 꼬리의 「1층 N」을 context 검사기가 대조 · 202611/20261103j S3)
const tap = process.env.OXSDK_TEST_TAP ? ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${process.env.OXSDK_TEST_TAP}`] : []
// ★실행 중 불변식 점검 — 시험마다 끝에 위반 0(SDK:IMPL-LINK-PROJECTION 「디버그 빌드 · 시험」 · 위반 주입 시험은 스스로 비운다)
const setup = join(out, '_invariants_setup.mjs')
writeFileSync(setup, `import { afterEach } from 'node:test'
import assert from 'node:assert/strict'
globalThis.__OXLENS_INVARIANT_VIOLATIONS__ = []
afterEach(() => {
  const v = globalThis.__OXLENS_INVARIANT_VIOLATIONS__.splice(0)
  assert.deepEqual(v, [], 'SDK:IMPL-LINK-PROJECTION — 실행 중 불변식 위반 0')
})
`)
const r = spawnSync(process.execPath, ['--test', `--test-timeout=${timeout}`, '--import', setup, ...tap, ...built], { stdio: 'inherit' })
process.exit(r.status ?? 1)
