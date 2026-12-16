import { relative, sep } from 'node:path'

export const SOURCE_ATTRIBUTE = 'data-retake-source'

export function sourcePlugin({ root, skip = [] }) {
  return ({ types: t }) => ({
    name: 'retake-source',
    visitor: {
      JSXOpeningElement(path, state) {
        const file = state.filename
        if (!file || !file.startsWith(root) || file.includes(`${sep}node_modules${sep}`) || skip.some((dir) => file.startsWith(dir))) return
        const name = path.node.name
        if (name.type !== 'JSXIdentifier' || !/^[a-z]/.test(name.name)) return
        if (path.node.attributes.some((attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === SOURCE_ATTRIBUTE)) return
        const loc = path.node.loc
        if (!loc) return
        const where = `${relative(root, file).split(sep).join('/')}:${loc.start.line}:${loc.start.column + 1}`
        path.node.attributes.push(t.jsxAttribute(t.jsxIdentifier(SOURCE_ATTRIBUTE), t.stringLiteral(where)))
      },
    },
  })
}
