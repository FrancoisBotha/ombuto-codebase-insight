Rails.application.routes.draw do
  # Plain verbs, root and the three handler forms.
  root "home#index"

  get "about", to: "pages#about", as: :about
  get "/health" => "health#show"
  post "contact", to: "pages#contact"
  put "settings", controller: "settings", action: "update"
  patch "settings/theme", to: "settings#theme"
  delete "session", to: "sessions#destroy"
  get "profile", controller: :profiles, action: :show
  get "users/:id/card", to: "users#card", as: :user_card
  match "search", to: "search#index", via: [:get, :post]
  match "ping" => "health#ping", via: :get

  # Resources: defaults, only / except, nesting, member and collection.
  resources :users do
    member do
      post :activate
    end
    collection do
      get :search
    end
    resources :posts, only: [:index, :create]
  end
  resource :account, except: [:destroy]
  resources :photos, only: %i[index show]

  # Concerns and shallow nesting.
  concern :commentable do
    resources :comments, only: [:index, :create]
  end
  resources :articles, only: [:index, :show], concerns: :commentable
  resources :projects, shallow: true do
    resources :tasks, only: [:index, :show, :create, :destroy]
  end

  # Namespaces.
  namespace :admin do
    root to: "dashboard#index"
    get "stats", to: "dashboard#stats"
    resources :users, only: [:index, :show, :update]
  end

  namespace :api do
    namespace :v1 do
      get "me", to: "users#me"
      resources :users, only: [:index, :show]
    end
  end

  # Scopes: path, module and name prefix.
  scope "/legacy", as: "legacy" do
    get "orders", to: "orders#index"
  end
  scope path: "/v2", module: "api/v2", as: "v2" do
    get "status", to: "status#show"
  end
  scope module: "storefront" do
    get "faq", to: "faq#show"
  end

  # Engines and route files.
  mount ReportsEngine::Engine => "/reports"
  draw :billing

  # Dynamic routes: a loop, a variable and an ENV conditional.
  %w[terms privacy].each do |page|
    get page, to: "pages##{page}"
  end
  backstage = "backstage"
  get backstage, to: "backstage#index"
  if ENV["ENABLE_BETA"]
    get "beta", to: "beta#index"
  end
end
