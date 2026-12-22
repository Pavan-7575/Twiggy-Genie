import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || 'An unexpected UI error occurred.',
    };
  }

  componentDidCatch(error, info) {
    if (typeof console !== 'undefined') {
      console.error('Twiggy Genie UI error boundary:', error, info?.componentStack);
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="error-boundary" role="alert">
          <div className="error-boundary-card">
            <div className="chat-empty-icon" style={{ background: 'var(--error-soft)', borderColor: 'var(--error-border)', color: 'var(--error-crimson)' }}>
              <AlertTriangle size={24} aria-hidden="true" />
            </div>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Something went wrong</h1>
            <p style={{ margin: 0, color: 'var(--ink-secondary)', fontSize: 13.5 }}>
              {this.state.message}
            </p>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button type="button" className="btn btn-primary" onClick={this.handleReset}>
                <RotateCcw size={15} aria-hidden="true" />
                Try again
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => window.location.reload()}
              >
                Reload page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
