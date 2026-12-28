// Sem isto, um erro ao desenhar a tela deixa a página em branco. Registra o erro e oferece recarregar.
import { Component, type ReactNode } from "react";
import { reportClientError } from "../services/errorReporter";

export class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error): void {
    reportClientError("render", error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;

    return (
      <div className="app-crash" role="alert">
        <h1>Algo deu errado</h1>
        <p>O erro foi registrado. Recarregue a página para voltar ao desenho guardado neste navegador.</p>
        <button type="button" onClick={() => window.location.reload()}>
          Recarregar
        </button>
      </div>
    );
  }
}
