# Public computation / private storage boundary

Public Actions runs deterministic synthetic regression and external card execution. Private storage contains sensitive records, keys, ledgers and reports; do not run private Actions for routine QA. These generic gate modules contain no reading data or credentials. Tests must not invoke production RNG, submit draw requests, or access private archives. Changes to the gate must be tested here before production use. Private runtime copies must match the tested source blobs. Never publish plaintext reading data or private keys.
