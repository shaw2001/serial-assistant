'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const {compile} = require('tailwindcss')
const {transform} = require('esbuild')

// Build Tailwind utilities from the installed components only. Keep Preflight
// out of the legacy serial UI: its reset is scoped to .su-kit in app.css.
module.exports = async function glassCSS(root, inputs) {
  const theme = await fs.readFile(require.resolve('tailwindcss/theme.css'), 'utf8')
  const compiler = await compile(theme + '\n@custom-variant dark (&:where(.dark,.dark *));\n@tailwind utilities;')
  const candidates = new Set()
  for (const file of Object.keys(inputs)) {
    if (!/\.(jsx|tsx)$/.test(file) || file.includes('node_modules')) continue
    const src = await fs.readFile(path.resolve(root, file), 'utf8')
    // Kit utility names are static tokens, including arbitrary bracket values.
    for (const token of src.split(/[\s"'\x60${}]+/)) if (token) candidates.add(token)
  }
  const css = compiler.build([...candidates])
  return (await transform(css, { loader:'css', target:'chrome130', minify:true })).code
}
