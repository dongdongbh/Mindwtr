import { createContext } from 'react';
import type { TaskGroupShows, TaskStatus } from '@mindwtr/core';

export const TaskGroupShowsContext = createContext<TaskGroupShows | undefined>(undefined);
export const ImpliedStatusContext = createContext<TaskStatus | undefined>(undefined);
