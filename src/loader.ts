// Registers the Web Component and window.Lookalike command API.

import { resolveAndCreateWidget } from "./core/config"
import { installLoader } from "./core/loader"
import "./element"

installLoader(resolveAndCreateWidget)
