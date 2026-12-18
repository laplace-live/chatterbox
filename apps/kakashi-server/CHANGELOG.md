# @laplace.live/kakashi-server

## 0.1.3

### Patch Changes

- 9369637: An invalid `KAKASHI_PORT` now reports the value that was rejected, instead of `Invalid port: undefined`.

## 0.1.2

### Patch Changes

- 7e949ec: refactor: re-send room follows on every hub update instead of tracking which were sent, and skip roster broadcasts that didn't change

## 0.1.1

### Patch Changes

- de35b9d: fix: publish the release with its signed binaries attached; 0.1.0 shipped without them because releases are immutable once published

## 0.1.0

### Minor Changes

- 67eed99: feat: first release of kakashi-server, the local relay behind Copy Ninja
