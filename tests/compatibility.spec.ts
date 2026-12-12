import { readFileSync } from 'node:fs'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, it } from 'vitest'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

describe('DSH installation compatibility', () => {
  it.each(['0.3.0-alpha.1', '0.3.0-rc.1', '0.3.1'])('admits DSH %s without exemptions', (version) => {
    expect(evaluatePluginCompatibility(manifest, {}, version)).toBeUndefined()
  })

  it.each(['0.1.7-rc.1', '0.2.0-rc.1', '0.3.0-alpha.0', '0.4.0'])('rejects unverified DSH %s', (version) => {
    expect(evaluatePluginCompatibility(manifest, {}, version)).toMatchObject({
      runtimeVersion: version,
      exempted: false,
    })
  })

  it('reproduces a peer-range rejection when engines.dsh is absent', () => {
    const peerDependencies = Object.fromEntries(Object.entries(manifest.peerDependencies).map(([name, range]) => [
      name, name.startsWith('@deepseek-ai/dsh-') ? '^0.1.7-rc.2 || ^0.2.0-rc.2' : range,
    ]))
    const { dsh: _dsh, ...engines } = manifest.engines
    expect(evaluatePluginCompatibility({ ...manifest, engines, peerDependencies }, {}, '0.3.0-alpha.1'))
      .toMatchObject({ runtimeVersion: '0.3.0-alpha.1', exempted: false })
  })
})
