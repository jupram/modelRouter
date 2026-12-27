# Switchboard

Local Windows chat with a two-arm contextual bandit. Double-click **Start.cmd** or run **npm start** from this folder, then open http://127.0.0.1:3211. The launcher reopens an existing server. For a fresh copy, use Node.js 24 and run **npm ci** first if starting from the terminal. Run **npm test** for the offline test suite.

## Start and stop

Use **Stop** in the header to close the chat backend and its private Ollama process, including GPU inference runners. **Start** launches them again. The lightweight launcher on port 3211 stays available so the controls work even after a page reload. Open tabs keep their messages and drafts through a stop and start. Reloading a tab clears that tab's chat. A separately started Ollama instance or a server supplied through OLLAMA_URL is left running.

Stop affects all tabs. An interrupted response is not used for training. Downloaded models and saved learning stay on disk. To exit the launcher too, press Ctrl+C in the Switchboard terminal after stopping.

## Download once

Before opening chat, double-click **Download Models.cmd** or run **npm run models**. Wait for “Both models ready” and then launch **Start.cmd**. Alternatively, in the app choose **Download models** and then **Download missing models**. Keep the server running until both are installed. Use the same button to retry an interrupted transfer. The button becomes **Models** when everything is installed.

The first launch downloads a checksum-verified Windows Ollama build into .runtime. Model setup pulls ministral-3:3b (~3 GB) and mistral-small3.2:24b (~15 GB) into the default Ollama cache. Installed models are skipped. They stay on disk between sessions and load into GPU memory on demand. A prompt can be sent as soon as its selected model is installed.

No API key is needed. The local Ollama service uses 127.0.0.1:11519. To reuse another local Ollama server, set OLLAMA_URL to its loopback URL before starting.

## Use

- Choose a sample or type your own prompt. The inspector previews the decision. Enter sends and Shift+Enter inserts a line break. The long example is editable.
- The inspector records the decision made before learning from the answer. Inspect on an older turn revisits that decision with its current reward. Clear the composer first. On narrow screens scroll below the chat.
- Helpful or Unhelpful replaces the provisional quality score. Click the same rating again to return to provisional scoring. New chat clears the conversation while keeping learning.
- Conversations live in the open browser tab. Reloading loses messages. The router saves feature vectors, model choices, random IDs, token counts, duration, truncation and rating edits in .data/learning.json. On first start it imports .data/observations.json if present. To reset learning, close the server and move both files outside .data. Only run one server per data file.
- Each request uses up to 12,000 input characters plus recent conversation (up to eight pairs, 9,000 history characters and 16,000 combined characters), a 16,384-token context and up to 2,048 new tokens. Character limits approximate token capacity. Dense or multilingual input may hit the context limit sooner.

## Learned weights

Open **Learned weights** in the Route inspector. Each table compares starting weights with the weights after a selected reward. Change is the difference from the previous update. Use the arrows to step through rewards or select Latest. Ratings replace the original reward without adding an observation. For older imported records, only the final rating was saved, so the timeline reconstructs a single step per answer.

## Routing

Each model has its own ridge regression with A initialized to 4I and b initialized to 4 times its starting weights in router.js. The five features are a bias, length including discounted history, reasoning terms, code cues and multiple constraints. The latter four are clipped to [0,1]. These are English-oriented heuristics. A high percentage means a strong signal, not a calibrated difficulty probability.

The preview maximizes xᵀA⁻¹b + α √(xᵀA⁻¹x). Ties favor 3B. For the selected arm only, add xxᵀ to A and reward × x to b. Replaying observations uses Sherman–Morrison inverse updates. Revising a vote replaces the previous reward without changing the observation count.

In **Routing settings**, adjust α (default 1.8) and the chance of trying the other model on send (default 5%). The latter is sampled once per request when both models are ready. Set it to zero for pure LinUCB. The selection chart counts completed answers once, regardless of subsequent ratings. **Reset weights** archives the current observations in .data before resetting the weights and counts. Settings are saved separately.

Reward = quality − 0.15 × min(seconds / 30, 1) − 0.12 × min(output tokens / 1024, 1) × parameters in billions / 24.

Time includes loading. Compute is a proxy for generation work. Quality is 1 for helpful, 0 for unhelpful, and otherwise 0.55 for a completed answer or 0.25 for a length cutoff. No judge checks factual correctness. Without ratings, the policy learns mostly from speed and output cost. The initial weights and constants are adjustable assumptions.
