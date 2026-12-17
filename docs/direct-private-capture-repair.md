# Direct private capture repair (inactive)
The previous public RNG transport required GPT to transfer a one-time private decryption key. This candidate removes that dependency from the capture stage. It uses the existing protected public worker's scoped private repository credential, HTTPS, and private Git storage. No raw receipt or key is sent to public Git, logs, artifacts or issues.

The candidate reuses the pinned original Python trace function, reserves the exact authorized ID in private Git before RNG, and persists the exact trace before any interpretation. An executing or failed state blocks new draws. Historical encrypted receipts remain unchanged.

Not ready for activation: integrate protected issue event/context validation, reconcile old and new inventories, add direct receipt verification and deterministic scoring bridge support, preserve failure evidence and test the entire transaction using synthetic fixtures. Do not install a live trigger or modify protected main until these gates pass. No live draw is authorized by this branch.
