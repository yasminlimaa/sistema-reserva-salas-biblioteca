import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { erro: null };
  }

  static getDerivedStateFromError(erro) {
    return { erro };
  }

  render() {
    if (this.state.erro) {
      return (
        <div style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
          <h2>Erro ao renderizar a tela da porta</h2>
          <pre style={{ background: '#fee2e2', padding: 12, borderRadius: 8 }}>
            {String(this.state.erro?.message || this.state.erro)}
          </pre>
        </div>
      );
    }

    return this.props.children;
  }
}