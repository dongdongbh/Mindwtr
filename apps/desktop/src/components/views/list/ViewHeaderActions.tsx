import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { ViewChrome } from './ViewChrome';


export const ViewHeaderActionsTarget = createContext<HTMLElement | null>(null);

export function ViewHeaderActions({ children }: { children: ReactNode }) {
    const target = useContext(ViewHeaderActionsTarget);
    return <ViewChrome>{target ? createPortal(children, target) : children}</ViewChrome>;
}
