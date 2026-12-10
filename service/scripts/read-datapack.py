"""Read the Data Pack and run the scoring engine's WORKFLOW rules for the local seed."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
import codecash_engine as engine
import dataset

pack, _, _, voided = dataset.load(Path(sys.argv[2]), workflow=True)
evaluations = engine.evaluate_all(pack, profile="WORKFLOW", voided=voided)
fields = ("status", "reason_code", "decision", "evidence", "missing",
          "unauthorized", "open_dispute_ids", "valid_rejection_count",
          "valid_approval_count", "quorum")
print(json.dumps({
    "contracts": pack.contracts,
    "milestones": pack.milestones,
    "parties": pack.parties,
    "events": pack.events,
    "evaluations": {
        mid: {key: result[key] for key in fields}
        for mid, result in evaluations.items()
    },
}))
