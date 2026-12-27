# Inventory counters

Read the latest recorded recognition snapshot. The summary counts eligible, parsed and excluded paths. The consistency operator checks that recorded file and exclusion counts agree with the inventory and that each eligible record has a SHA-256 reference. It cannot prove current filesystem contents or grant acceptance.

Request inventory.summary or inventory.consistency through the project gateway after activation. Both use empty input. The declarative package has no executable code, dependencies, filesystem access, install hook or external service. License pending.
