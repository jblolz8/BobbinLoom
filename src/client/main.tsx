import React from "react";
import ReactDOM from "react-dom/client";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import "./styles.css";
import App from "./App";
import { ErrorBoundary } from "./components/common/ErrorBoundary/ErrorBoundary";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TooltipProvider delayDuration={250} skipDelayDuration={100}>
      <ErrorBoundary
        fallbackTitle="BobbinLoom encountered an unexpected error"
        fallbackDescription="A rendering error occurred in the application shell. Your saved stories and settings are safe on disk."
        showReload
      >
        <App />
      </ErrorBoundary>
    </TooltipProvider>
  </React.StrictMode>,
);
