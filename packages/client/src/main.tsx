import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { Gallery } from "./Gallery.tsx";
import "./fonts.ts";
import "./styles.css";
import "./review.css";
import "./skins-extra.css";
import "./skins-detail.css";
import "./skins-vscode.css";

const gallery = new URLSearchParams(location.search).has("gallery");
createRoot(document.getElementById("root")!).render(gallery ? <Gallery /> : <App />);
