import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles/pageStyles";
import App from "./App";
import "./index.css";
// Polish & motion layer: must stay after App and index.css so it loads last.
import "./styles/polish.css";
// Consistency layer (one shell, one page-header style, type floor): loads after polish.
import "./styles/refine.css";
// Shared page parts (header, stat tiles, panels, status labels): loads last.
import "./styles/pages.css";
import { AuthProvider } from "./auth/AuthContext";

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <AuthProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </AuthProvider>
  </React.StrictMode>
);
