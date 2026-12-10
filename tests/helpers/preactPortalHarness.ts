export interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown>;
  containerInfo?: unknown;
}

export interface ScopedHookBucket {
  slots: unknown[];
  refs: Array<{ current: unknown }>;
  cursor: number;
  refCursor: number;
}

export interface ScopedHookRegistry {
  withScope<T>(scopeKey: string, render: () => T): T;
}

/**
 * Recognizes a Preact `createPortal(child, container)` VNode in both minified
 * (`props.__v`) and unminified (`props._vnode`) builds and extracts its inner
 * VNode without invoking Preact's internal `Portal` component without a `this`
 * instance.
 */
export function isPreactPortalVNode(vnode: VNodeLike): boolean {
  return (
    typeof vnode.type === 'function' &&
    'containerInfo' in vnode &&
    vnode.containerInfo !== undefined &&
    vnode.props !== undefined
  );
}

export function getPreactPortalChild(vnode: VNodeLike): unknown {
  if (!vnode.props) return null;
  if ('_vnode' in vnode.props) return vnode.props._vnode;
  if ('__v' in vnode.props) return vnode.props.__v;
  if ('vnode' in vnode.props) return vnode.props.vnode;
  return null;
}

/**
 * Recursively expands Preact function-component VNodes in unit tests while:
 * 1. Unwrapping Preact `createPortal` VNodes safely instead of calling
 *    `Portal(props)` without a component instance.
 * 2. Scoping mocked hook slots per component path/occurrence so conditionally
 *    mounted siblings (e.g., MotionGraphEditor + StudioContextMenu) never
 *    collide hook state slots across renders.
 */
export function expandPreactVNode(
  node: unknown,
  options?: {
    skipComponents?: ReadonlySet<unknown>;
    hooks?: ScopedHookRegistry;
    path?: string;
  },
): unknown {
  const path = options?.path ?? 'root';
  const skipComponents = options?.skipComponents;
  const hooks = options?.hooks;

  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item, idx) =>
      expandPreactVNode(item, { skipComponents, hooks, path: `${path}[${idx}]` }),
    );
  }

  const vnode = node as VNodeLike;

  if (isPreactPortalVNode(vnode)) {
    return expandPreactVNode(getPreactPortalChild(vnode), {
      skipComponents,
      hooks,
      path: `${path}#portal`,
    });
  }

  if (typeof vnode.type === 'function') {
    if (skipComponents?.has(vnode.type)) {
      return vnode;
    }
    const fn = vnode.type as ((props: Record<string, unknown>) => unknown) & { name?: string };
    const scopeKey = `${path}/${fn.name || 'Anonymous'}`;
    const rendered = hooks
      ? hooks.withScope(scopeKey, () => fn(vnode.props ?? {}))
      : fn(vnode.props ?? {});
    return expandPreactVNode(rendered, { skipComponents, hooks, path: scopeKey });
  }

  if (vnode.props && 'children' in vnode.props) {
    return {
      ...vnode,
      props: {
        ...vnode.props,
        children: expandPreactVNode(vnode.props.children, {
          skipComponents,
          hooks,
          path: `${path}.${typeof vnode.type === 'string' ? vnode.type : 'el'}`,
        }),
      },
    };
  }

  return vnode;
}
