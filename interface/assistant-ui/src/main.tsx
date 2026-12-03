import { createRoot } from "react-dom/client";
import { MyRuntimeProvider } from "@/app/MyRuntimeProvider";
import Home from "@/app/page";
import "@/app/globals.css";

createRoot(document.getElementById("root")!).render(
  <MyRuntimeProvider>
    <Home />
  </MyRuntimeProvider>,
);
