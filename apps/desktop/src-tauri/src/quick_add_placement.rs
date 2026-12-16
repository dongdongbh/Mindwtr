use tauri::{LogicalPosition, PhysicalPosition, PhysicalRect, PhysicalSize, Position};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MonitorGeometry {
    AppKit,
    Gtk,
    Win32,
}

impl MonitorGeometry {
    pub(crate) fn current() -> Self {
        if cfg!(target_os = "windows") {
            Self::Win32
        } else if cfg!(target_os = "macos") {
            Self::AppKit
        } else {
            Self::Gtk
        }
    }

    fn places_in_points(self) -> bool {
        self != Self::Win32
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct MonitorReading {
    pub(crate) position: PhysicalPosition<i32>,
    pub(crate) size: PhysicalSize<u32>,
    pub(crate) work_area: PhysicalRect<i32, u32>,
    pub(crate) scale_factor: f64,
}

impl From<&tauri::Monitor> for MonitorReading {
    fn from(monitor: &tauri::Monitor) -> Self {
        Self {
            position: *monitor.position(),
            size: *monitor.size(),
            work_area: *monitor.work_area(),
            scale_factor: monitor.scale_factor(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CursorDisplay {
    Found,
    OffEveryDisplay,
    Unreadable,
}

impl CursorDisplay {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Found => "found",
            Self::OffEveryDisplay => "off-every-display",
            Self::Unreadable => "unreadable",
        }
    }
}

pub(crate) const QUICK_ADD_MIN_HEIGHT: f64 = 200.0;
pub(crate) const QUICK_ADD_MAX_HEIGHT: f64 = 760.0;
pub(crate) const QUICK_ADD_WORK_AREA_MARGIN: f64 = 48.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct QuickAddPlacement {
    pub(crate) monitor_index: usize,
    pub(crate) cursor: CursorDisplay,
    pub(crate) position: Position,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct QuickAddWindowFit {
    pub(crate) logical_height: f64,
    pub(crate) position: Option<Position>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct DesktopRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl DesktopRect {
    fn scaled(position: PhysicalPosition<i32>, size: PhysicalSize<u32>, divisor: f64) -> Self {
        Self {
            x: f64::from(position.x) / divisor,
            y: f64::from(position.y) / divisor,
            width: f64::from(size.width) / divisor,
            height: f64::from(size.height) / divisor,
        }
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }
}

fn monitor_bounds(geometry: MonitorGeometry, monitor: &MonitorReading) -> DesktopRect {
    let divisor = if geometry.places_in_points() {
        monitor.scale_factor
    } else {
        1.0
    };
    DesktopRect::scaled(monitor.position, monitor.size, divisor)
}

fn monitor_work_area(geometry: MonitorGeometry, monitor: &MonitorReading) -> DesktopRect {
    let divisor = match geometry {
        MonitorGeometry::AppKit => monitor.scale_factor,
        MonitorGeometry::Gtk | MonitorGeometry::Win32 => 1.0,
    };
    DesktopRect::scaled(monitor.work_area.position, monitor.work_area.size, divisor)
}

pub(crate) fn quick_add_placement(
    geometry: MonitorGeometry,
    monitors_primary_first: &[MonitorReading],
    cursor: Option<PhysicalPosition<f64>>,
    window_logical_size: (f64, f64),
) -> Option<QuickAddPlacement> {
    let primary = monitors_primary_first.first()?;
    let cursor_divisor = if geometry.places_in_points() {
        primary.scale_factor
    } else {
        1.0
    };
    let cursor_monitor = cursor.and_then(|cursor| {
        let (x, y) = (cursor.x / cursor_divisor, cursor.y / cursor_divisor);
        monitors_primary_first
            .iter()
            .position(|monitor| monitor_bounds(geometry, monitor).contains(x, y))
    });
    let (monitor_index, cursor_display) = match (cursor, cursor_monitor) {
        (_, Some(index)) => (index, CursorDisplay::Found),
        (Some(_), None) => (0, CursorDisplay::OffEveryDisplay),
        (None, None) => (0, CursorDisplay::Unreadable),
    };
    let monitor = &monitors_primary_first[monitor_index];
    let work_area = monitor_work_area(geometry, monitor);
    let window_scale = if geometry.places_in_points() {
        1.0
    } else {
        monitor.scale_factor
    };
    let (window_width, window_height) = (
        window_logical_size.0 * window_scale,
        window_logical_size.1 * window_scale,
    );
    let x = work_area.x + ((work_area.width - window_width).max(0.0) / 2.0).floor();
    let y = work_area.y + ((work_area.height - window_height).max(0.0) / 4.0).floor();
    let position = if geometry.places_in_points() {
        Position::Logical(LogicalPosition::new(x, y))
    } else {
        Position::Physical(PhysicalPosition::new(x.round() as i32, y.round() as i32))
    };
    Some(QuickAddPlacement {
        monitor_index,
        cursor: cursor_display,
        position,
    })
}

pub(crate) fn quick_add_window_fit(
    geometry: MonitorGeometry,
    monitor: Option<&MonitorReading>,
    current_outer_position: Option<PhysicalPosition<i32>>,
    window_scale_factor: f64,
    requested_logical_height: f64,
) -> Option<QuickAddWindowFit> {
    if !requested_logical_height.is_finite() {
        return None;
    }

    let safe_window_scale = if window_scale_factor.is_finite() && window_scale_factor > 0.0 {
        window_scale_factor
    } else {
        1.0
    };

    let work_area = monitor.map(|m| monitor_work_area(geometry, m));
    let max_height = match (monitor, work_area) {
        (Some(m), Some(area)) => {
            let monitor_scale = if m.scale_factor.is_finite() && m.scale_factor > 0.0 {
                m.scale_factor
            } else {
                1.0
            };
            let logical_work_area_height = if geometry.places_in_points() {
                area.height
            } else {
                area.height / monitor_scale
            };
            QUICK_ADD_MAX_HEIGHT.min(
                (logical_work_area_height - QUICK_ADD_WORK_AREA_MARGIN).max(QUICK_ADD_MIN_HEIGHT),
            )
        }
        _ => QUICK_ADD_MAX_HEIGHT,
    };

    let logical_height = requested_logical_height
        .ceil()
        .clamp(QUICK_ADD_MIN_HEIGHT, max_height);

    let position = match (monitor, work_area, current_outer_position) {
        (Some(m), Some(area), Some(current_pos)) => {
            let monitor_scale = if m.scale_factor.is_finite() && m.scale_factor > 0.0 {
                m.scale_factor
            } else {
                1.0
            };
            let (current_x, current_y, fitted_height_in_space) = if geometry.places_in_points() {
                (
                    f64::from(current_pos.x) / safe_window_scale,
                    f64::from(current_pos.y) / safe_window_scale,
                    logical_height,
                )
            } else {
                (
                    f64::from(current_pos.x),
                    f64::from(current_pos.y),
                    logical_height * monitor_scale,
                )
            };
            let work_area_bottom = area.y + area.height;
            if current_y + fitted_height_in_space > work_area_bottom {
                let next_y = (work_area_bottom - fitted_height_in_space)
                    .max(area.y)
                    .floor();
                if geometry.places_in_points() {
                    Some(Position::Logical(LogicalPosition::new(current_x, next_y)))
                } else {
                    Some(Position::Physical(PhysicalPosition::new(
                        current_x.round() as i32,
                        next_y.round() as i32,
                    )))
                }
            } else {
                None
            }
        }
        _ => None,
    };

    Some(QuickAddWindowFit {
        logical_height,
        position,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: (f64, f64) = (620.0, 420.0);

    fn monitor(x: i32, y: i32, width: u32, height: u32, scale_factor: f64) -> MonitorReading {
        MonitorReading {
            position: PhysicalPosition::new(x, y),
            size: PhysicalSize::new(width, height),
            work_area: PhysicalRect {
                position: PhysicalPosition::new(x, y),
                size: PhysicalSize::new(width, height),
            },
            scale_factor,
        }
    }

    fn retina_laptop_with_external_display_on_the_right() -> [MonitorReading; 2] {
        [
            monitor(0, 0, 2880, 1800, 2.0),
            monitor(1440, 0, 1920, 1080, 1.0),
        ]
    }

    #[test]
    fn macos_cursor_on_right_half_of_retina_primary_stays_on_primary() {
        let monitors = retina_laptop_with_external_display_on_the_right();
        let cursor_in_points = (1000.0, 300.0);
        let tao_cursor = PhysicalPosition::new(cursor_in_points.0 * 2.0, cursor_in_points.1 * 2.0);

        let placement =
            quick_add_placement(MonitorGeometry::AppKit, &monitors, Some(tao_cursor), WINDOW)
                .unwrap();

        assert_eq!(placement.monitor_index, 0);
        assert_eq!(placement.cursor, CursorDisplay::Found);
        assert_eq!(
            placement.position,
            Position::Logical(LogicalPosition::new(410.0, 120.0))
        );
    }

    #[test]
    fn macos_cursor_on_external_display_opens_in_its_upper_quarter_in_points() {
        let monitors = retina_laptop_with_external_display_on_the_right();
        let cursor_in_points = (2000.0, 500.0);
        let tao_cursor = PhysicalPosition::new(cursor_in_points.0 * 2.0, cursor_in_points.1 * 2.0);

        let placement =
            quick_add_placement(MonitorGeometry::AppKit, &monitors, Some(tao_cursor), WINDOW)
                .unwrap();

        assert_eq!(placement.monitor_index, 1);
        assert_eq!(
            placement.position,
            Position::Logical(LogicalPosition::new(2090.0, 165.0))
        );
    }

    #[test]
    fn macos_display_above_the_primary_has_a_negative_origin() {
        let monitors = [
            monitor(0, 0, 2880, 1800, 2.0),
            monitor(-240, -1080, 1920, 1080, 1.0),
        ];
        let tao_cursor = PhysicalPosition::new(100.0 * 2.0, -500.0 * 2.0);

        let placement =
            quick_add_placement(MonitorGeometry::AppKit, &monitors, Some(tao_cursor), WINDOW)
                .unwrap();

        assert_eq!(placement.monitor_index, 1);
        assert_eq!(
            placement.position,
            Position::Logical(LogicalPosition::new(410.0, -915.0))
        );
    }

    #[test]
    fn windows_mixed_scale_uses_physical_pixels_and_scales_the_window() {
        let monitors = [
            monitor(0, 0, 1920, 1080, 1.0),
            monitor(1920, 0, 3840, 2160, 1.5),
        ];
        let cursor = PhysicalPosition::new(2500.0, 400.0);

        let placement =
            quick_add_placement(MonitorGeometry::Win32, &monitors, Some(cursor), WINDOW).unwrap();

        assert_eq!(placement.monitor_index, 1);
        assert_eq!(
            placement.position,
            Position::Physical(PhysicalPosition::new(3375, 382))
        );
    }

    #[test]
    fn windows_work_area_leaves_out_the_taskbar() {
        let mut primary = monitor(0, 0, 1920, 1080, 1.0);
        primary.work_area = PhysicalRect {
            position: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(1920, 1032),
        };

        let placement = quick_add_placement(
            MonitorGeometry::Win32,
            &[primary],
            Some(PhysicalPosition::new(10.0, 10.0)),
            WINDOW,
        )
        .unwrap();

        assert_eq!(
            placement.position,
            Position::Physical(PhysicalPosition::new(650, 153))
        );
    }

    #[test]
    fn gtk_work_area_is_already_in_logical_pixels() {
        let mut primary = monitor(0, 0, 3840, 2160, 2.0);
        primary.work_area = PhysicalRect {
            position: PhysicalPosition::new(0, 32),
            size: PhysicalSize::new(1920, 1048),
        };

        let placement = quick_add_placement(
            MonitorGeometry::Gtk,
            &[primary],
            Some(PhysicalPosition::new(200.0, 200.0)),
            WINDOW,
        )
        .unwrap();

        assert_eq!(
            placement.position,
            Position::Logical(LogicalPosition::new(650.0, 189.0))
        );
    }

    #[test]
    fn unreadable_cursor_falls_back_to_the_primary_display() {
        let monitors = [
            monitor(0, 0, 1920, 1080, 1.0),
            monitor(1920, 0, 1920, 1080, 1.0),
        ];

        let placement =
            quick_add_placement(MonitorGeometry::Win32, &monitors, None, WINDOW).unwrap();

        assert_eq!(placement.monitor_index, 0);
        assert_eq!(placement.cursor, CursorDisplay::Unreadable);
    }

    #[test]
    fn cursor_off_every_display_falls_back_to_the_primary_display() {
        let monitors = [
            monitor(0, 0, 1920, 1080, 1.0),
            monitor(1920, 0, 1920, 1080, 1.0),
        ];

        let placement = quick_add_placement(
            MonitorGeometry::Win32,
            &monitors,
            Some(PhysicalPosition::new(5000.0, 5000.0)),
            WINDOW,
        )
        .unwrap();

        assert_eq!(placement.monitor_index, 0);
        assert_eq!(placement.cursor, CursorDisplay::OffEveryDisplay);
    }

    #[test]
    fn window_larger_than_the_work_area_pins_to_its_top_left() {
        let placement = quick_add_placement(
            MonitorGeometry::Win32,
            &[monitor(-1280, 0, 500, 300, 1.0)],
            Some(PhysicalPosition::new(-1000.0, 100.0)),
            WINDOW,
        )
        .unwrap();

        assert_eq!(
            placement.position,
            Position::Physical(PhysicalPosition::new(-1280, 0))
        );
    }

    #[test]
    fn no_monitors_gives_no_placement() {
        assert_eq!(
            quick_add_placement(MonitorGeometry::AppKit, &[], None, WINDOW),
            None
        );
    }

    #[test]
    fn fit_clamps_to_min_height() {
        let primary = monitor(0, 0, 1920, 1080, 1.0);
        let fit = quick_add_window_fit(
            MonitorGeometry::Gtk,
            Some(&primary),
            Some(PhysicalPosition::new(650, 200)),
            1.0,
            120.0,
        )
        .unwrap();

        assert_eq!(fit.logical_height, 200.0);
        assert_eq!(fit.position, None);
    }

    #[test]
    fn fit_clamps_to_max_height_on_tall_work_area() {
        let primary = monitor(0, 0, 1920, 1080, 1.0);
        let fit = quick_add_window_fit(
            MonitorGeometry::Gtk,
            Some(&primary),
            Some(PhysicalPosition::new(650, 100)),
            1.0,
            900.0,
        )
        .unwrap();

        assert_eq!(fit.logical_height, 760.0);
        assert_eq!(fit.position, None);
    }

    #[test]
    fn fit_clamps_to_short_work_area_minus_margin() {
        let primary = monitor(0, 0, 1366, 600, 1.0);
        let fit = quick_add_window_fit(
            MonitorGeometry::Gtk,
            Some(&primary),
            Some(PhysicalPosition::new(373, 20)),
            1.0,
            700.0,
        )
        .unwrap();

        assert_eq!(fit.logical_height, 552.0);
        assert_eq!(fit.position, None);
    }

    #[test]
    fn fit_moves_window_up_when_bottom_overflows_work_area_on_gtk_hidpi() {
        let mut primary = monitor(0, 0, 3840, 2160, 2.0);
        primary.work_area = PhysicalRect {
            position: PhysicalPosition::new(0, 32),
            size: PhysicalSize::new(1920, 1048),
        };
        let fit = quick_add_window_fit(
            MonitorGeometry::Gtk,
            Some(&primary),
            Some(PhysicalPosition::new(1300, 1400)),
            2.0,
            500.0,
        )
        .unwrap();

        assert_eq!(fit.logical_height, 500.0);
        assert_eq!(
            fit.position,
            Some(Position::Logical(LogicalPosition::new(650.0, 580.0)))
        );
    }

    #[test]
    fn fit_moves_window_up_when_bottom_overflows_work_area_on_win32_scaled() {
        let mut primary = monitor(0, 0, 1920, 1080, 1.5);
        primary.work_area = PhysicalRect {
            position: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(1920, 1032),
        };
        let fit = quick_add_window_fit(
            MonitorGeometry::Win32,
            Some(&primary),
            Some(PhysicalPosition::new(300, 600)),
            1.5,
            400.0,
        )
        .unwrap();

        assert_eq!(fit.logical_height, 400.0);
        assert_eq!(
            fit.position,
            Some(Position::Physical(PhysicalPosition::new(300, 432)))
        );
    }

    #[test]
    fn fit_rejects_non_finite_heights_and_handles_missing_monitor() {
        assert_eq!(
            quick_add_window_fit(MonitorGeometry::AppKit, None, None, 2.0, f64::NAN),
            None
        );
        assert_eq!(
            quick_add_window_fit(MonitorGeometry::AppKit, None, None, 2.0, f64::INFINITY),
            None
        );
        let fit = quick_add_window_fit(MonitorGeometry::AppKit, None, None, 2.0, 820.0).unwrap();
        assert_eq!(fit.logical_height, 760.0);
        assert_eq!(fit.position, None);
    }
}
