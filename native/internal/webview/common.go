package webview2

import "unsafe"

// This is copied from webview/webview.
// The documentation is included for convenience.

// Hint is used to configure window sizing and resizing behavior.
type Hint int

const (
	// HintNone specifies that width and height are default size
	HintNone Hint = iota

	// HintFixed specifies that window size can not be changed by a user
	HintFixed

	// HintMin specifies that width and height are minimum bounds
	HintMin

	// HintMax specifies that width and height are maximum bounds
	HintMax
)

// WebView is the interface for the webview.
type WebView interface {
	BlockedNavigations() uint64

	// PageZoomDisabled reports the WebView2 setting read back at startup.
	PageZoomDisabled() bool

	// BackgroundState is the put_DefaultBackgroundColor HRESULT and the
	// colour read back as 0xAARRGGBB.
	BackgroundState() (hr uint32, argb uint32)

	// RefreshHost re-applies WebView2 bounds/visibility after a size change
	// and returns the client rectangle used.
	RefreshHost(visible bool) (left, top, right, bottom int32)
	// SetHostVisible changes WebView2 visibility (put_IsVisible).
	SetHostVisible(visible bool)
	// ResizeHost puts the WebView2 bounds to the current client rectangle.
	ResizeHost()
	// NotifyHostMoved calls NotifyParentWindowPositionChanged.
	NotifyHostMoved()

	// Run runs the main loop until it's terminated. After this function exits -
	// you must destroy the webview.
	Run()

	// Terminate stops the main loop. It is safe to call this function from
	// a background thread.
	Terminate()

	// Dispatch posts a function to be executed on the main thread. You normally
	// do not need to call this function, unless you want to tweak the native
	// window.
	Dispatch(f func())

	// Destroy destroys a webview and closes the native window.
	Destroy()

	// Window returns a native window handle pointer. When using GTK backend the
	// pointer is GtkWindow pointer, when using Cocoa backend the pointer is
	// NSWindow pointer, when using Win32 backend the pointer is HWND pointer.
	Window() unsafe.Pointer

	// SetTitle updates the title of the native window. Must be called from the UI
	// thread.
	SetTitle(title string)

	// SetSize updates native window size. See Hint constants.
	SetSize(w int, h int, hint Hint)

	// Navigate navigates webview to the given URL. URL may be a data URI, i.e.
	// "data:text/text,<html>...</html>". It is often ok not to url-encode it
	// properly, webview will re-encode it for you.
	Navigate(url string)

	// SetHtml sets the webview HTML directly.
	// The origin of the page is `about:blank`.
	SetHtml(html string)

	// SetHtmlChecked is SetHtml but reports a rejected navigation, e.g. a page
	// over the NavigateToString size cap, instead of leaving a blank window.
	SetHtmlChecked(html string) error

	// SetHtmlWithStartup runs packaged startup code only after the trusted HTML
	// document loads. The script does not count towards the document URL limit.
	SetHtmlWithStartup(html, startup string) error

	// Init injects JavaScript code at the initialization of the new page. Every
	// time the webview will open a the new page - this initialization code will
	// be executed. It is guaranteed that code is executed before window.onload.
	Init(js string)

	// Eval evaluates arbitrary JavaScript code. Evaluation happens asynchronously,
	// also the result of the expression is ignored. Use RPC bindings if you want
	// to receive notifications about the results of the evaluation.
	Eval(js string)

	// Bind binds a callback function so that it will appear under the given name
	// as a global JavaScript function. Internally it uses webview_init().
	// Callback receives a request string and a user-provided argument pointer.
	// Request string is a JSON array of all the arguments passed to the
	// JavaScript function.
	//
	// f must be a function
	// f must return either value and error or just error
	Bind(name string, f interface{}) error
}
