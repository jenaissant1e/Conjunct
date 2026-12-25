import { Component, type ReactNode } from 'react'
import { Copy, RotateCcw, TriangleAlert } from 'lucide-react'
import { Button, Empty } from '../ui'
/** `whole` = the entire window failed, so the only honest recovery is a reload. */
export class ErrorBoundary extends Component<{ children: ReactNode; what: string; whole?: boolean }, { err: Error | null; copied: boolean }> {
  state = { err: null as Error | null, copied: false }
  static getDerivedStateFromError(e: unknown) { return { err: e instanceof Error ? e : new Error(String(e)) } }
  componentDidCatch(e: unknown) { console.error(e) }
  render() {
    const { err, copied } = this.state
    if (!err) return this.props.children
    const chunk = /dynamically imported module|Importing a module/i.test(err.message)
    return (
      <Empty icon={<TriangleAlert size={22} />} title={`${this.props.what} stopped working`}
        body={<>{chunk ? 'Part of the app could not be loaded. Reload the window.' : 'Your sessions and files are safe.'}<code className="sh-err selectable">{err.message}</code></>}
        action={<>
          <Button variant="primary" icon={<RotateCcw size={15} />} onClick={() => (this.props.whole || chunk ? location.reload() : this.setState({ err: null }))}>{this.props.whole || chunk ? 'Reload the window' : 'Try again'}</Button>
          <Button variant="ghost" icon={<Copy size={15} />} onClick={() => void navigator.clipboard.writeText(`${err.message}\n${err.stack ?? ''}`).then(() => this.setState({ copied: true }))}>{copied ? 'Copied' : 'Copy details'}</Button>
        </>} />
    )
  }
}
