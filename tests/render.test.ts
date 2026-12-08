import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { bundleModule } from './helpers/bundle.ts'

test('default screen renders skewed checkpoint on the policy topology', async () => {
  const bundle = await bundleModule('src/App.tsx')
  try {
    const { App } = await bundle.load()
    const html = renderToStaticMarkup(React.createElement(App))
    assert.match(html, /弹性检查点迁移/)
    assert.match(html, /按节点负载分配/)
    assert.match(html, /worker-01/)
    assert.match(html, /容量与恢复校验/)
    assert.match(html, /只追加，不覆盖/)
    assert.match(html, /运行记录/)
    assert.doesNotMatch(html, /NaN|undefined/)
    assert.doesNotMatch(html, /推荐方案已验证/)
    assert.match(html, /结论状态<\/span><b class="metric-word">待执行/)
    assert.match(html, /未放置|空闲节点/)
  } finally {
    await bundle.dispose()
  }
})
