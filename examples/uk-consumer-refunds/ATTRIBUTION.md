# Attribution — UK consumer refund law fixture

The files in `source/` contain verbatim extracts of UK legislation, used as the
real-world input for Loophole's analysis fixtures.

## Licence

This material is Crown copyright and is reproduced under the terms of the
[Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/),
which permits copying, publishing, distributing and adapting the information
provided that the source is acknowledged.

> Contains public sector information licensed under the Open Government Licence v3.0.

## Sources

| File | Provision | Retrieved from |
|---|---|---|
| `ccr-2013-reg-28.txt` | The Consumer Contracts (Information, Cancellation and Additional Charges) Regulations 2013, reg. 28 — Limits of application | https://www.legislation.gov.uk/uksi/2013/3134/regulation/28 |
| `ccr-2013-reg-29.txt` | ibid., reg. 29 — Right to cancel | https://www.legislation.gov.uk/uksi/2013/3134/regulation/29 |
| `ccr-2013-reg-30.txt` | ibid., reg. 30 — Normal cancellation period | https://www.legislation.gov.uk/uksi/2013/3134/regulation/30 |
| `ccr-2013-reg-34.txt` | ibid., reg. 34 — Reimbursement by trader in the event of withdrawal or cancellation | https://www.legislation.gov.uk/uksi/2013/3134/regulation/34 |
| `cra-2015-s-20.txt` | Consumer Rights Act 2015, s. 20 — Right to reject | https://www.legislation.gov.uk/ukpga/2015/15/section/20 |

Retrieved 15 August 2026, reflecting the legislation as revised at that date.

## How the text was prepared

Extracted from the `data.xht?view=snippet` representation published by
legislation.gov.uk. Processing was limited to:

- removing HTML markup and presentational extent markers (for example "U.K.");
- decoding character entities;
- collapsing runs of whitespace;
- **excluding editorial annotations** (commencement information and amendment
  notes), which are not part of the enacted text and must never appear inside a
  quotation.

The wording of the provisions themselves is unaltered. This matters beyond
tidiness: Loophole's validator checks every quoted clause against the source
document at a recorded character span, so any paraphrase or silent edit here
would cause the fixture to fail validation.

## Important limitation

These fixtures exist to demonstrate automated consistency analysis of policy
text. Loophole reports structural properties of a model — where rules collide or
where a scenario has no stated outcome. It does not interpret law, and a finding
is **not** a legal opinion. Statutory provisions routinely confer cumulative
rights that coexist by design, and reading a reported collision as a legal defect
would be a mistake.
