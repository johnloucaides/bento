# Linux lab internals

See [Linux in Bento](../../README.md) for the current build and qualification instructions. The original frame, guest recipes, package codec, source integration and browser test are maintained here. Build the guest using the pinned Buildroot recipe, pack the frame using a hash-pinned asset manifest, and apply the integration patch only to the pinned disposable fork checkout. Use the Docker build for the complete development workflow. The frame sandbox is not proof of hardware or OS isolation.
