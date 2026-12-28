// Antes de tudo: o restante do app pode pedir identificadores já ao ser carregado.
import "./polyfills/randomUuid";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { installErrorReporting } from "./services/errorReporter";
import "./styles/globals.css";
import "./styles/cloud.css";

const root = document.getElementById("root");

if (root === null) {
  throw new Error("Root element not found.");
}

installErrorReporting();

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
