import { Component, type ErrorInfo, type ReactNode } from 'react'
import { reportError } from '../lib/errors'

/** If a page crashes, show the error and a way out instead of a blank screen (and log it). Give it a `key` per page. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError(error, info.componentStack ?? '')
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-lg text-center">
          <h1 className="font-serif text-2xl">Something went wrong</h1>
          <pre className="mt-4 max-h-48 overflow-auto rounded-lg bg-sunken p-3 text-left text-xs whitespace-pre-wrap text-muted">
            {error.name}: {error.message}
          </pre>
          <div className="mt-5 flex justify-center gap-2">
            <button className="btn-primary" onClick={() => window.location.reload()}>
              Reload
            </button>
            <button
              className="btn"
              onClick={() => {
                window.location.hash = ''
                this.setState({ error: null })
              }}
            >
              Library
            </button>
          </div>
        </div>
      </div>
    )
  }
}
