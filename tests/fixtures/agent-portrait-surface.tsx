import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentPortrait } from "../../src/bundled/agents/AgentCard";
import "../../src/shared/styles/globals.css";

const loadedPicture = "https://images.example/custom-agent-portrait.png";
const community = "https://community.example";
const uploadedPicture = `${community}/media/${"a".repeat(64)}.gif`;

function Fixture() {
  const [picture, setPicture] = useState(loadedPicture);
  return (
    <main style={{ padding: 40 }}>
      <button type="button" onClick={() => setPicture(uploadedPicture)}>
        Use portrait with a missing thumbnail
      </button>
      <section aria-label="Custom agent portrait">
        <div style={{ width: 96, height: 96 }}>
          <AgentPortrait
            agent={{ name: "Kettle", picture }}
            community={community}
            animate
          />
        </div>
      </section>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
